import { escape as esc } from './logic.mjs';

const colors=['#005dc9','#168578','#d08012','#8060b0','#c64f6f','#49717c'];
export function invoiceChartControls(view,chart) {
  const views=['Graph','Pivot'].map(name=>`<button type="button" data-action="invoice-report-view" data-value="${name}" aria-pressed="${name===view}">${name}</button>`).join('');
  const charts=['Bar','Line','Pie'].map(name=>`<button type="button" data-action="invoice-report-chart" data-value="${name}" aria-pressed="${name===chart}">${name} Chart</button>`).join('');
  return `<div class="calendar-controls"><div aria-label="View switcher">${views}</div>${view==='Graph'?`<div aria-label="Change graph">${charts}</div>`:''}</div>`;
}

export function invoiceChartMarkup(report,chart) {
  const currencies=[...new Set(report.rows.map(row=>row.Currency))];
  return currencies.map(currency=>`<figure class="invoice-chart"><figcaption>${esc(report.filters.measure)} · ${esc(currency)}${chart==='Pie'?' · absolute values':''}</figcaption><canvas width="1120" height="340" data-invoice-chart="${esc(currency)}" aria-label="${esc(chart+' chart, '+currency)}"></canvas></figure>`).join('');
}

export function drawInvoiceCharts(root,report,chart='Bar') {
  const canvases=root.querySelectorAll('[data-invoice-chart]');
  if(!canvases.length||report?.kind!=='invoice_analysis')return;
  const groups=Map.groupBy(report.rows,row=>row.Currency);
  for(const canvas of canvases) {
    const rows=groups.get(canvas.dataset.invoiceChart),draw=canvas.getContext('2d');
    if(!draw||!rows?.length)continue;
    const values=rows.map(row=>row.Measure);
    const width=canvas.width,height=canvas.height;
    draw.font='14px Lato, sans-serif';
    if(chart==='Pie'){
      const total=values.reduce((n,value)=>n+Math.abs(value),0);
      let start=-Math.PI/2;
      values.forEach((value,index)=>{
        if(!value||!total)return;
        const end=start+2*Math.PI*Math.abs(value)/total;
        draw.beginPath();draw.moveTo(width/2,height/2);draw.arc(width/2,height/2,height*.42,start,end);draw.closePath();
        draw.fillStyle=colors[index%colors.length];draw.fill();
        start=end;
      });
      continue;
    }
    const left=85,right=20,top=24,bottom=height-42;
    const min=Math.min(0,...values),max=Math.max(0,...values),range=max-min||1;
    const y=value=>bottom-(value-min)*(bottom-top)/range;
    const step=(width-left-right)/rows.length,x=index=>left+step*(index+.5);
    for(let line=0;line<=4;line++){
      const value=min+range*line/4,level=y(value);
      draw.strokeStyle='#dee2e6';
      draw.beginPath();draw.moveTo(left,level);draw.lineTo(width-right,level);draw.stroke();
      draw.fillStyle='#495057';draw.textAlign='right';
      draw.fillText(new Intl.NumberFormat(undefined,{maximumFractionDigits:2,notation:'compact'}).format(value),left-8,level+4);
    }
    if(chart==='Line'){draw.beginPath();draw.strokeStyle=colors[0];draw.lineWidth=2;}
    rows.forEach((row,index)=>{
      if(chart==='Bar') {
        draw.fillStyle=row.Measure<0?colors[4]:colors[0];
        draw.fillRect(x(index)-step*.32,Math.min(y(row.Measure),y(0)),step*.64,Math.abs(y(row.Measure)-y(0)));
      } else if(index===0)draw.moveTo(x(index),y(row.Measure));
      else draw.lineTo(x(index),y(row.Measure));
      if(index%Math.max(1,Math.ceil(rows.length/10))===0){
        draw.textAlign='center';draw.fillStyle='#212529';
        draw.fillText(String(row.Group).slice(0,18),x(index),bottom+23,Math.max(step* Math.ceil(rows.length/10)-6,8));
      }
    });
    if(chart==='Line') {
      draw.stroke();
      draw.fillStyle=colors[0];
      rows.forEach((row,index)=>{draw.beginPath();draw.arc(x(index),y(row.Measure),3,0,2*Math.PI);draw.fill();});
    }
  }
}
