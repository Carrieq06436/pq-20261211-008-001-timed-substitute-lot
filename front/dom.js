export function node(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === false) continue;
    if (name.startsWith('on')) element.addEventListener(name.slice(2).toLowerCase(), value);
    else element.setAttribute(name, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child !== null && child !== undefined && child !== false) element.append(child);
  }
  return element;
}

export function title(name, help) {
  return node('header', {class: 'panel-heading'}, node('h2', {}, name),
    help && node('p', {class: 'muted'}, help));
}

export function button(label, onClick, attributes = {}) {
  return node('button', {type: 'button', onClick, ...attributes}, label);
}

let labelId = 0;

export function field(label, control) {
  const id = 'field-label-' + ++labelId;
  control.setAttribute('aria-labelledby', id);
  return node('label', {class: 'field'}, node('span', {id}, label), control);
}

export function input(name, attributes = {}) {
  return node('input', {name, required: true, ...attributes});
}

export function select(name, options, value = '') {
  const control = node('select', {name, required: true});
  control.append(node('option', {value: '', disabled: true}, '请选择'));
  for (const option of options) {
    control.append(node('option', {value: option.id, disabled: option.ok === false},
      option.name ?? option.title ?? option.id));
  }
  control.value = String(value);
  return control;
}

export function form(label, onSubmit, fields, disabled = false) {
  const element = node('form', {class: 'form', onSubmit: event => {
    event.preventDefault();
    onSubmit(Object.fromEntries(new FormData(element)));
  }}, fields, node('button', {type: 'submit', class: 'primary', disabled}, label));
  return element;
}

export function table(label, columns, rows) {
  return node('div', {class: 'scroll', tabindex: '0', role: 'region', 'aria-label': label},
    node('table', {},
      node('thead', {}, node('tr', {}, columns.map(heading => node('th', {scope: 'col'}, heading)))),
      node('tbody', {}, rows.map(row => node('tr', {},
        row.map(cell => node('td', {}, cell)))))));
}

export function facts(items) {
  return node('dl', {class: 'facts'}, items.map(([label, value]) =>
    node('div', {}, node('dt', {}, label), node('dd', {}, String(value ?? '—')))));
}
