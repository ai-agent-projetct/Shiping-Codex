const inspectionTables=['Interior Inspection','Exterior Inspection'];

export function checklistDraft(requestType, items, existing={}) {
  const lines=structuredClone(existing);
  for(const item of items) {
    const name=String(item.Name || '').trim();
    const category=item.Category;
    if(!name || !['Interior','Exterior'].includes(category))continue;
    const table=category+' Inspection';
    const rows=lines[table] ||= [];
    if(!rows.some(row=>row['Checklist Detail']===name))rows.push({'Checklist Detail':name,OK:false,Damaged:false});
  }
  if (inspectionTables.some(table=>(lines[table]?.length || 0)>1000)) {
    throw Object.assign(Error(`The ${requestType} checklist exceeds 1,000 inspection lines.`),{status:422});
  }
  return lines;
}

export function validateInspection(values) {
  for (const table of inspectionTables) for (const row of values.lines?.[table] || []) {
    if ([true,'true'].includes(row.OK) && [true,'true'].includes(row.Damaged)) {
      throw Object.assign(Error('An inspection item cannot be marked both OK and Damaged.'),{status:422});
    }
  }
}
