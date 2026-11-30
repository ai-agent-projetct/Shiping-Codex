const fail=message=>{throw Object.assign(Error(message),{status:422});};

export function numeric(value,label,max=1e10) {
  if(value===''||value==null)return 0;
  if(!['number','string'].includes(typeof value)||!/^\d+(\.\d{1,6})?$/.test(String(value))||!Number.isFinite(Number(value))||Number(value)>max)
    fail(`${label} must be a non-negative number (up to 6 decimal places).`);
  return Number(value);
}

export function cents(value,label) {
  numeric(value,label,1e9);
  const [whole,fraction='']=String(value || 0).split('.');
  return Number(whole)*100+Number((fraction+'00').slice(0,2))+(Number(fraction[2] || 0)>=5?1:0);
}

export function signedCents(value,label) {
  const text=String(value ?? '');
  return text.startsWith('-')&&text.length>1?-cents(text.slice(1),label):cents(value,label);
}

export function safeAmount(value) {
  if(!Number.isSafeInteger(value))fail('Amount exceeds the supported precision.');
  return value;
}
