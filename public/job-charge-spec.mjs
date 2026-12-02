export const jobChargeSides = {
  revenue: { title:'Revenue Charge', party:'Customer', rate:'Sell Rate per Unit', tariff:'sell' },
  cost: { title:'Cost Charge', party:'Vendor', rate:'Cost Rate per Unit', tariff:'buy' }
};

export function hasJobCharge(row, side) {
  const {rate,tariff}=jobChargeSides[side];
  return row['Charge Side']===side || Number(row[rate])>0 || Boolean(row['Tariff Sources']?.[tariff]);
}
