export const isSeaJobList = model => model === 'export_jobs' || model === 'import_jobs';

export const optionalJobColumns = [
  'CRO No', 'Transport Mode', 'Shipment Type', 'Cargo Type', 'Tags', 'Service Mode', 'Incoterms', 'Responsible',
  'Packs', 'Packs UoM', 'Gross Weight', 'Gross Weight UoM', 'Volumetric Weight', 'Volumetric Weight UoM',
  'Net Weight', 'Net Weight UoM', 'Volume', 'Volume UoM', 'Chargeable (KG)', 'Chargeable Uom',
  'Vessel', 'Voyage Number', 'Shipping Line', 'Origin', 'Origin Port', 'Destination', 'Destination Port',
  'ETD', 'ETA', 'ATD', 'ATA', 'Master BL No', 'Vessel Cut-Off Date', 'BOE Number', 'BOE Date',
  'Ownership', 'Ownership Name', 'IGM Number', 'IGM Date', 'DO Number', 'DO Issue Date',
  'Payment Terms', 'Job Type', 'Empty Depot'
];

const jobAliases = new Map([
  ['Voyage Number','Voyage No'], ['Origin Port','Port Of Loading'], ['Destination Port','Port Of Discharge'],
  ['Master BL No','MBL No'], ['Job Type','Shipment Job Type']
]);

export function jobFieldKeys(field) {
  return jobAliases.has(field) ? [field,jobAliases.get(field)] : [field];
}
