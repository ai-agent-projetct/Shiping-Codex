import { escape as h } from './logic.mjs';
import { isSeaJobList, optionalJobColumns } from './job-lists.mjs';

const presence = { set: 'is set', unset: 'is not set' };
const operators = {
  text: { contains: 'contains', excludes: "doesn't contain", eq: 'is equal to', ne: 'is not equal to', ...presence },
  state: { eq: 'is', ne: 'is not', ...presence },
  date: {
    between: 'is between', eq: 'is equal to', ne: 'is not equal to',
    gt: 'is after', lt: 'is before', gte: 'is after or equal to', lte: 'is before or equal to', ...presence
  }
};
const maxConditions = 8;
const maxText = 120;
const unary = operator => Object.hasOwn(presence, operator);

export function collectionFields(def, model) {
  return [...new Set([
    ...(def.columns || []), ...(def.required || []), ...(def.sections || []).flatMap(section => section.fields || []),
    ...Object.values(def.tabContent || {}).flatMap(tab => tab.fields || []),
    ...(isSeaJobList(model) ? optionalJobColumns : [])
  ])].sort((a,b) => a.localeCompare(b));
}

export function filterType(def, field) {
  if (['State','Status'].includes(field) && def.states?.length) return 'state';
  if (/^(ATA|ATD|ETA|ETD|EDT|ADT|Starting at|Ending At)$/.test(field)) return 'datetime-local';
  if (def.fieldTypes?.[field] === 'date' || /\bdate\b/i.test(field)) return 'date';
  return 'text';
}

const optionsFor = type => operators[type === 'datetime-local' ? 'date' : type];
const hasDate = type => type === 'date' || type === 'datetime-local';

export function normalizeListFilters(def, conditions, model) {
  if (!Array.isArray(conditions) || conditions.length > maxConditions) throw Error('Choose up to eight filter conditions.');
  const fields = new Set(collectionFields(def,model));
  return conditions.map(condition => {
    const { field, operator, value, end } = condition || {};
    const type = filterType(def, field);
    if (!fields.has(field) || !Object.hasOwn(optionsFor(type), operator)) throw Error('Choose a filter field and comparison from the list.');
    if (unary(operator)) return { field, operator };
    const values = operator === 'between' ? [value,end] : [value];
    if (values.some(input => typeof input !== 'string' || !input.trim() || input.length > maxText)) {
      throw Error('Enter a value for each filter condition.');
    }
    if (hasDate(type) && values.some(input => !validDate(input, type))) throw Error('Enter a valid date for each date comparison.');
    if (operator === 'between' && value > end) throw Error('Enter the earlier date first.');
    return { field, operator, value: value.trim(), ...(operator === 'between' ? { end } : {}) };
  });
}

function validDate(value, type) {
  const pattern = type === 'date' ? /^\d{4}-\d{2}-\d{2}$/ : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
  if (!pattern.test(value)) return false;
  const date = new Date(type === 'date' ? value : value+'Z');
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
}

function options(values, selected) {
  return values.map(([value,label]) => `<option value="${h(value)}"${value===selected?' selected':''}>${h(label)}</option>`).join('');
}

function valueInputs(def, field, operator, value = '', end = '') {
  if (unary(operator)) return '';
  const type = filterType(def, field);
  if (type === 'state') return `<label>Value<select name="value">${options(def.states.map(state=>[state,state]), value)}</select></label>`;
  const input = (name, label, inputValue) => `<label>${label}<input name="${name}" type="${type}" value="${h(inputValue)}" maxlength="${maxText}" required></label>`;
  return operator === 'between' ? input('value','From',value)+input('end','To',end) : input('value','Value',value);
}

function conditionRow(def, fields, { field=fields[0], operator=Object.keys(optionsFor(filterType(def,field)))[0], value, end } = {}) {
  return `<fieldset class="filter-condition">
    <span class="filter-or">or</span>
    <label>Field<select name="field">${options(fields.map(name=>[name,name]),field)}</select></label>
    <label>Comparison<select name="operator">${options(Object.entries(optionsFor(filterType(def,field))),operator)}</select></label>
    <div class="filter-values">${valueInputs(def,field,operator,value,end)}</div>
    <button type="button" class="filter-remove" aria-label="Remove condition">×</button>
  </fieldset>`;
}

export function renderCustomFilter(def, conditions, model) {
  const fields = collectionFields(def,model);
  if (!fields.length) return '';
  const rows = conditions.length ? conditions : [undefined];
  return `<details class="custom-filter"><summary>Add Custom Filter</summary><form class="custom-filter-form">
    <div class="filter-conditions">${rows.map(condition => conditionRow(def,fields,condition)).join('')}</div>
    <div class="filter-buttons"><button type="submit" class="primary">Apply</button><button type="button" class="filter-add">Add a condition</button></div>
    <div role="alert" class="error" hidden></div>
  </form></details>`;
}

export function bindCustomFilter(form, def, model, onApply) {
  const conditions = form.querySelector('.filter-conditions');
  const add = form.querySelector('.filter-add');
  const updateButtons = () => {
    add.disabled = conditions.children.length >= maxConditions;
    for (const remove of conditions.querySelectorAll('.filter-remove')) remove.disabled = conditions.children.length === 1;
  };
  updateButtons();
  add.onclick = () => {
    conditions.insertAdjacentHTML('beforeend', conditionRow(def,collectionFields(def,model)));
    conditions.lastElementChild.querySelector('select').focus();
    updateButtons();
  };
  conditions.onclick = event => {
    if (!event.target.matches('.filter-remove')) return;
    event.target.closest('fieldset').remove();
    conditions.lastElementChild.querySelector('select').focus();
    updateButtons();
  };
  conditions.onchange = event => {
    if (!['field','operator'].includes(event.target.name)) return;
    const row = event.target.closest('fieldset');
    const field = row.querySelector('[name=field]').value;
    const operator = row.querySelector('[name=operator]');
    if (event.target.name === 'field') operator.innerHTML = options(Object.entries(optionsFor(filterType(def,field))));
    row.querySelector('.filter-values').innerHTML = valueInputs(def,field,operator.value);
  };
  form.onsubmit = event => {
    event.preventDefault();
    const alert = form.querySelector('[role=alert]');
    try {
      const rows = Array.from(conditions.children, row => Object.fromEntries(
        Array.from(row.querySelectorAll('select,input'), input => [input.name,input.value])
      ));
      onApply(normalizeListFilters(def,rows,model));
    } catch (error) {
      alert.textContent = error.message;
      alert.hidden = false;
    }
  };
}

export function describeListFilters(def, conditions) {
  return conditions.map(({field,operator,value,end}) => [
    field, optionsFor(filterType(def,field))[operator], value, end && 'and '+end
  ].filter(Boolean).join(' ')).join(' or ');
}
