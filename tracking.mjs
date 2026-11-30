function invalid(message) {
  throw Object.assign(new Error(message), {status:422});
}

export const movementColumns = ['Manifest','Service Job','Booking Number','BL Number','Container Number','Container Size','Activity Date','Activity Mode','Activity','Current Location','UN/LOCODE','Status','Transporter','Created by','Created on','Vessel','Voyage','Shipper','Container Status'];

export function movementValues(input, job, registry, user, previous, date) {
  if (!job || job.archived) invalid('Select an active local service job.');
  const v=job.values;
  const parties=v.lines?.Parties || [];
  if (!parties.some(p=>p['Party Type']==='Principal' && String(p.Party || '').trim())) invalid('Add a Principal to the job’s Parties list before recording a container activity.');
  if (!String(input['Container Number'] || '').trim()) invalid('Container Number is required.');
  const line=(v.lines?.['Container Detail'] || []).find(row=>row.Container===input['Container Number']);
  if (!line && !registry) invalid('Choose a container from the job or the local container registry.');
  for (const key of ['Activity','Activity Date','Current Location']) if (!String(input[key] || '').trim()) invalid(key+' is required.');
  const observedDate=String(input['Activity Date']).slice(0,10);
  const parsed=new Date(observedDate+'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10)!==observedDate) invalid('Enter a valid activity date.');
  if (previous && previous['Service Job']!==job.number) invalid('The service job on a saved movement cannot be changed.');
  return {
    ...input,'Service Job':job.number,'Service Job ID':job.id,'Job Model':job.model,
    Manifest:v.Manifest || '', 'Booking Number':v['Pre Booking'] || '', 'BL Number':v['House BL No'] || '',
    'Container Size':line?.['Size/Type'] || registry?.values['Size/Type'] || '',
    Vessel:v.Vessel || '',Voyage:v['Voyage No'] || '',Shipper:parties.find(p=>p['Party Type']==='Shipper')?.Party || '',
    'Created by':previous?.['Created by'] || user.name,'Created on':previous?.['Created on'] || date
  };
}
