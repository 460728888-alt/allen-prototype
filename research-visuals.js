const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
const price = value => value.toFixed(2);

export function coverageStrip(coverage) {
  const size=coverage?.poolSize, usable=coverage?.usable;
  if (!Number.isSafeInteger(size) || size<=0 || !Number.isSafeInteger(usable) || usable<0 || usable>size) return '';
  const label='股票池中可判断 '+usable+' 只，共 '+size+' 只';
  return '<span class="coverage-strip" role="img" aria-label="'+label+'" title="'+label+'"><i style="width:'+(100*usable/size)+'%"></i></span>';
}

// Geometry describes distances in yuan. A triangle locates the actual close.
export function structurePriceDiagram(close, breakout, invalidation) {
  if (![close,breakout,invalidation].every(positive) || breakout<=invalidation) return '';
  const low=Math.min(close,invalidation), high=Math.max(close,breakout);
  const position=value=>6+88*((value-low)/(high-low));
  const summary=close<=invalidation?'收盘已触及失效参考':close<breakout?'收盘仍低于突破参考':'收盘已达到突破参考，成交量与后续守位需另行核对';
  return '<figure class="structure-price"><figcaption>'+summary+'</figcaption>'+
    '<div class="structure-axis" aria-hidden="true"><i class="stop" style="left:'+position(invalidation)+'%"></i>'+
    '<i class="break" style="left:'+position(breakout)+'%"></i><i class="close" style="left:'+position(close)+'%"></i></div>'+
    '<div class="structure-key"><span>┆ 失效 '+price(invalidation)+'</span><span>│ 突破 '+price(breakout)+'</span><b>▾ 收盘 '+price(close)+'</b></div></figure>';
}

export function stageDistributionBar(count,total) {
  if (!Number.isSafeInteger(total) || total<=0 || !Number.isSafeInteger(count) || count<0 || count>total) return '';
  const label='本阶段 '+count+' 只，共 '+total+' 条结构线索';
  return '<span class="stage-distribution" role="img" aria-label="'+label+'" title="'+label+'"><i style="width:'+(100*count/total)+'%"></i></span>';
}
