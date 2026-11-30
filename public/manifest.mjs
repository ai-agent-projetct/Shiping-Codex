import { escape as esc } from './logic.mjs';

const jobModels = ['export_jobs', 'import_jobs', 'consolidations'];
const columns = ['Job ID', 'House BL No', 'Index No', 'Shipment Date', 'Master BL No', 'Cargo Type', 'Volume', 'Volume UoM'];
const path = ctx => `/api/records/manifest/${ctx.record.id}`;
const usable = ctx => !!ctx.record?.id && !ctx.edit && !ctx.record.archived;
const manifestData = ctx => ctx.manifestData?.manifest?.id === ctx.record?.id ? ctx.manifestData : null;
const cell = (job, name) => name === 'Job ID' ? job.number : name === 'Shipment Date' ? job.values['Shipment Date'] || job.values['Job Date'] : name === 'Master BL No' ? job.values['Master BL No'] || job.values['MBL No'] : job.values[name];
const jobLabel = (ctx, job) => ctx.catalog.models[job.model]?.title || job.model;

export function renderManifestJobs(ctx) {
  const data = manifestData(ctx), jobs = data?.jobs || [];
  const disabled = !usable(ctx) ? 'disabled title="Save the manifest before changing job links"' : '';
  return `<div class="line-tools"><button type="button" data-action="manifest-load" ${disabled}>Load Jobs</button><button type="button" data-action="manifest-link" ${disabled}>Link Jobs</button></div>${!ctx.record?.id ? '<p class="muted">Save this manifest before linking jobs.</p>' : ctx.edit ? '<p class="muted">Save or discard the current edits before changing job links.</p>' : ''}<div class="lines-wrap"><table class="lines" aria-label="Manifest jobs"><thead><tr>${columns.map(name => `<th scope="col">${esc(name)}</th>`).join('')}<th scope="col">Actions</th></tr></thead><tbody>${jobs.map(job => `<tr>${columns.map(name => `<td>${name === 'Job ID' ? `<a href="#" data-action="manifest-open-job" data-model="${esc(job.model)}" data-id="${job.id}" title="${esc(jobLabel(ctx, job))}">${esc(job.number)}</a>` : esc(cell(job, name))}</td>`).join('')}<td><button type="button" data-action="manifest-unlink" data-model="${esc(job.model)}" data-id="${job.id}" ${disabled}>Unlink</button></td></tr>`).join('')}${!jobs.length ? `<tr><td colspan="${columns.length+1}" class="muted">${data ? 'No jobs linked.' : 'Load jobs to inspect local associations.'}</td></tr>` : ''}</tbody></table></div>${data ? `<div class="totals"><div class="total-grid">${Object.entries(data.totals).map(([label, value]) => `<span>${esc(label)}</span><strong>${esc(value)}</strong>`).join('')}</div></div>` : ''}<p class="muted">Local links only; no manifest or EDI data is transmitted. Totals count HBL-bearing jobs, distinct master BL numbers and container details, using container summaries where details are absent.</p>`;
}

function acceptData(ctx, data) {
  ctx.manifestData = data;
  ctx.record = data.manifest;
  ctx.draft = structuredClone(data.manifest.values);
}

async function load(ctx) {
  const data = await ctx.api(path(ctx)+'/jobs');
  acceptData(ctx, data);
  ctx.render();
  return data;
}

async function openLinkDialog(ctx) {
  const manifestId = ctx.record.id;
  const typeOptions = ['<option value="">All job types</option>', ...jobModels.filter(model => ctx.catalog.models[model]?.coverage !== 'menu-only').map(model => `<option value="${esc(model)}">${esc(ctx.catalog.models[model].title)}</option>`)].join('');
  ctx.modal('Link Jobs', `<label for="manifest-job-type">Job type</label><select id="manifest-job-type" name="model">${typeOptions}</select><label for="manifest-job-search">Search job number or details</label><input id="manifest-job-search" name="query" type="search"><button type="button" data-manifest-search>Search</button><p class="muted">Select jobs from the displayed results. Jobs already assigned to a manifest are excluded.</p><div data-manifest-candidates></div>`, async form => {
    if (ctx.record.id !== manifestId) throw Error('The active manifest changed. Reopen Link Jobs.');
    const selected = [...form.querySelectorAll('input[name="job"]:checked')].map(input => ({model:input.dataset.model, id:Number(input.value), version:Number(input.dataset.version)}));
    if (!selected.length) throw Error('Select at least one job.');
    const result = await ctx.api(path(ctx)+'/link-jobs', 'POST', {version:ctx.record.version, link:selected});
    acceptData(ctx, result); ctx.render(); ctx.notify(`Linked ${selected.length} job${selected.length === 1 ? '' : 's'}.`);
  }, 'Link selected');
  const form = document.querySelector('#dialog form');
  const searchButton = form.querySelector('[data-manifest-search]');
  const search = async () => {
    searchButton.disabled = true;
    const target = form.querySelector('[data-manifest-candidates]');
    target.innerHTML = '<p class="muted">Loading…</p>';
    try {
      const query = new URLSearchParams({limit:80, q:form.elements.query.value.trim()});
      const selectedModel = form.elements.model.value;
      const models = selectedModel ? [selectedModel] : jobModels.filter(model => ctx.catalog.models[model]?.coverage !== 'menu-only');
      const results = await Promise.all(models.map(model => ctx.api(`/api/records/${model}?${query}`)));
      const jobs = results.flatMap(result => result.records).filter(job => !job.values['Manifest ID']);
      if (!form.isConnected) return;
      target.innerHTML = jobs.length ? `<table class="lines"><thead><tr><th>Select</th><th>Job ID</th><th>Type</th><th>House BL No</th></tr></thead><tbody>${jobs.map(job => `<tr><td><input type="checkbox" name="job" value="${job.id}" data-model="${esc(job.model)}" data-version="${job.version}" aria-label="Select ${esc(job.number)}"></td><td>${esc(job.number)}</td><td>${esc(jobLabel(ctx, job))}</td><td>${esc(job.values['House BL No'])}</td></tr>`).join('')}</tbody></table>${results.some(result => result.total > result.records.length) ? '<p class="muted">More jobs are available. Narrow your search to find the required job.</p>' : ''}` : '<p>No unassigned jobs match this search.</p>';
    } finally { searchButton.disabled = false; }
  };
  searchButton.onclick = () => search().catch(error => { const alert=form.querySelector('[role="alert"]'); alert.textContent=error.message; alert.hidden=false; });
  await search();
}

export async function manifestAction(name, element, ctx) {
  if (!name.startsWith('manifest-')) return false;
  if (name === 'manifest-open-job') { ctx.navigate(element.dataset.model, element.dataset.id); return true; }
  if (!usable(ctx)) { ctx.notify('Save or discard the manifest edits before changing job links.'); return true; }
  if (name === 'manifest-load') { await load(ctx); return true; }
  if (name === 'manifest-link') { await openLinkDialog(ctx); return true; }
  if (name === 'manifest-unlink') {
    const data = manifestData(ctx);
    const job = data?.jobs.find(item => item.model === element.dataset.model && item.id === Number(element.dataset.id));
    if (!job) throw Error('Reload jobs before changing this link.');
    ctx.modal('Unlink Job', `<p>Remove ${esc(job.number)} from this manifest? The job record will remain available.</p>`, async () => {
      const result = await ctx.api(path(ctx)+'/link-jobs', 'POST', {version:ctx.record.version, unlink:[{model:job.model,id:job.id,version:job.version}]});
      acceptData(ctx, result); ctx.render(); ctx.notify('Job unlinked.');
    }, 'Unlink');
    return true;
  }
  return false;
}
