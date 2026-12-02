// Estimate fees for one complete buy and one complete sale at the prices entered.
export function calculateStockFees(values) {
 const {buy,sell,qty,commission:brokerRate,minimum,stamp,transfer:transferRate}=values;
 if(![buy,sell,qty,brokerRate,minimum,stamp,transferRate].every(Number.isFinite)
  ||buy<=0||sell<=0||!Number.isInteger(qty)||qty<=0
  ||[brokerRate,minimum,stamp,transferRate].some(value=>value<0))return null;

 const commissionRate=brokerRate/10000,taxRate=stamp/10000,feeRate=transferRate/10000;
 const purchase=buy*qty,revenue=sell*qty;
 const buyCommission=Math.max(minimum,purchase*commissionRate);
 const commission=buyCommission+Math.max(minimum,revenue*commissionRate);
 const tax=revenue*taxRate,transfer=(purchase+revenue)*feeRate;
 const net=revenue-purchase-commission-tax-transfer,total=commission+tax+transfer;
 if(![purchase,revenue,commission,tax,transfer,net,total].every(Number.isFinite))return null;

 // A sale must cover both possible commissions, so the larger threshold wins.
 const cost=purchase+buyCommission+purchase*feeRate;
 const proceedsAfterTax=1-taxRate-feeRate;
 const proceedsAfterCommission=proceedsAfterTax-commissionRate;
 const breakEven=proceedsAfterCommission>0
  ?Math.max((cost+minimum)/proceedsAfterTax,cost/proceedsAfterCommission)/qty:null;
 return {commission,tax,transfer,total,net,breakEven:Number.isFinite(breakEven)?breakEven:null};
}
