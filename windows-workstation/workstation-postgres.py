"""Rehearse a logical PostgreSQL recovery locally, using a fresh loopback cluster."""
import argparse
import hashlib
import json
import os
import secrets
import shutil
import socket
import subprocess
import tempfile
from pathlib import Path

from workstation_data import PRIVATE, ROOT

BIN = ROOT / "runtime/postgresql-18.7/bin"


def run(source=None, destination=None):
    if destination and destination.exists():
        raise ValueError("Choose a new archive directory")
    if destination and not destination.resolve().is_relative_to((PRIVATE / "legacy-archives").resolve()):
        raise ValueError("Store recovered archives under workstation-private/legacy-archives")
    if source:
        source = source.resolve(strict=True)
        with source.open("rb") as stream:
            if stream.read(5) != b"PGDMP":
                raise ValueError("Expected a custom-format PostgreSQL dump")
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("PG")}
    admin = secrets.token_urlsafe(40)
    reader = secrets.token_urlsafe(40)
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    with tempfile.TemporaryDirectory(prefix="postgres-recovery-", dir=PRIVATE) as temp:
        scratch = Path(temp)
        cluster = scratch / "cluster"
        def pg(tool, *args, sql=None, user=None):
            local = env.copy()
            if user:
                local.update(PGHOST="127.0.0.1", PGPORT=str(port), PGUSER=user,
                             PGPASSWORD=admin if user == "local_admin" else reader,
                             PGCONNECT_TIMEOUT="5", PGCLIENTENCODING="UTF8")
            # A Windows postmaster can inherit a captured pipe after pg_ctl exits.
            output = subprocess.DEVNULL if tool == "pg_ctl" else subprocess.PIPE
            p = subprocess.run([BIN / (tool + ".exe"), *args], env=local, input=sql,
                               encoding="utf8", errors="replace", stdout=output, stderr=output,
                               creationflags=subprocess.CREATE_NO_WINDOW, timeout=1800)
            if p.returncode:
                # Database diagnostics can contain SQL, role credentials or private records.
                raise RuntimeError(f"{tool} failed (exit {p.returncode})")
            return (p.stdout or "").strip()
        pwfile = scratch / "init-password"
        pwfile.write_text(admin + "\n", encoding="ascii")
        try:
            pg("initdb", "-D", cluster, "-U", "local_admin", "--auth=scram-sha-256",
               "--locale=C", "--encoding=UTF8", "--pwfile", pwfile)
        finally:
            pwfile.unlink(missing_ok=True)
        pg("pg_ctl", "-D", cluster, "-l", scratch / "server.log", "-o",
           f"-h 127.0.0.1 -p {port}", "-w", "start")
        try:
            pg("psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-d", "postgres", user="local_admin",
               sql=f"CREATE ROLE archive_owner LOGIN PASSWORD '{reader}';\n")
            def fresh(name):
                pg("createdb", "-O", "archive_owner", name, user="local_admin")
            if not source:
                fresh("fixture")
                pg("psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-d", "fixture", user="archive_owner",
                   sql="CREATE TABLE recovery_probe(id integer PRIMARY KEY, sample jsonb);"
                       "INSERT INTO recovery_probe VALUES (1,'{\"check\":true}');")
                source = scratch / "recovery-test.dump"
                pg("pg_dump", "-Fc", "--no-owner", "--no-acl", "-d", "fixture", "-f", source, user="archive_owner")
            pg("pg_restore", "--list", source)
            fresh("restored")
            pg("pg_restore", "--single-transaction", "--exit-on-error", "--no-owner", "--no-acl",
               "-d", "restored", source, user="archive_owner")
            # Server-side identifier quoting also handles non-ASCII and unusual table names.
            counts_sql = """
CREATE TEMP TABLE restored_counts(schema_name text, table_name text, row_count bigint);
DO $$ DECLARE item record; n bigint; BEGIN
  FOR item IN SELECT schemaname, tablename FROM pg_tables
    WHERE schemaname NOT LIKE 'pg_%' AND schemaname <> 'information_schema'
  LOOP
    EXECUTE format('SELECT count(*) FROM %I.%I',item.schemaname,item.tablename) INTO n;
    INSERT INTO restored_counts VALUES(item.schemaname,item.tablename,n);
  END LOOP;
END $$;
SELECT coalesce(json_agg(restored_counts ORDER BY schema_name,table_name),'[]') FROM restored_counts;
"""
            counts = json.loads(pg("psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-d", "restored",
                                   user="archive_owner", sql=counts_sql))
            if source.parent == scratch:
                assert counts == [{"schema_name":"public", "table_name":"recovery_probe", "row_count":1}]
                assert pg("psql", "-XqAt", "-d", "restored", user="archive_owner",
                          sql="SELECT sample->>'check' FROM recovery_probe WHERE id=1;") == "true"
            with source.open("rb") as stream:
                original = hashlib.file_digest(stream, "sha256").hexdigest()
            if destination:
                destination.mkdir(parents=True, exist_ok=False)
                copy = destination / "original.dump"
                shutil.copyfile(source, copy)
                with copy.open("rb") as stream:
                    if hashlib.file_digest(stream, "sha256").hexdigest() != original:
                        raise ValueError("Archive copy hash mismatch")
                (destination / "inventory.json").write_text(json.dumps(
                    {"source_sha256":original, "tables":counts}, ensure_ascii=False, indent=2), encoding="utf8")
            return {"restore":"passed", "tables":len(counts), "rows":sum(t["row_count"] for t in counts),
                    "fixture":source.parent == scratch}
        finally:
            pg("pg_ctl", "-D", cluster, "-w", "-m", "fast", "stop")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--verify-dump", type=Path)
    parser.add_argument("--destination", type=Path)
    args = parser.parse_args()
    if args.destination and not args.verify_dump:
        parser.error("An archive destination requires a source dump")
    print(json.dumps(run(args.verify_dump, args.destination)))
