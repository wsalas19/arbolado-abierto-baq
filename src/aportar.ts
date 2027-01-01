import '@fontsource-variable/fraunces';
import '@fontsource-variable/inter';
import './landing.css';
import './aportar.css';
import {
  DUPLICATE_WARNING_METERS,
  ENUMS,
  UNIDENTIFIED_SPECIES,
  buildKeyRequestMailto,
  buildSubmissionPayload,
  cellFor,
  filterSpecies,
  findNearbyTrees,
  formatBarrioLabel,
  neighborCells,
  normalizeInvitationCode,
  parseInvitationHash,
  payloadFingerprint,
  stripEmplCode,
  type SpeciesEntry,
  type SubmissionFormValues,
} from './aportar-logic';
import { initTheme } from './theme';

const KEY_STORAGE = 'aabq:aportar:api-key';
const MIN_LAT = 10.85;
const MAX_LAT = 11.1;
const MIN_LON = -74.95;
const MAX_LON = -74.7;

const STATUS_LABELS: Record<string, string> = {
  pending: 'Pendiente',
  approved: 'Aprobado',
  rejected: 'Rechazado',
  duplicate: 'Duplicado',
  withdrawn: 'Retirado',
};
const OBSERVATION_LABELS: Record<string, string> = {
  campo: 'Campo',
  foto: 'Foto',
  vecino: 'Vecino',
  otro: 'Otro',
};
const REVIEW_REASON_LABELS: Record<string, string> = {
  incomplete: 'Información incompleta',
  duplicate: 'Duplicado',
  off_topic: 'Fuera de alcance',
  invalid: 'No válido',
  other: 'Otro',
};
const SPECIES_RESULT_LIMIT = 50;

type CatalogSpecies = SpeciesEntry;

interface FormError {
  key: string;
  message: string;
}

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Elemento #${id} no encontrado`);
  return node as T;
}

const apiKeyInput = byId<HTMLInputElement>('api-key');
const apiKeyStatus = byId<HTMLParagraphElement>('api-key-status');
const saveKeyButton = byId<HTMLButtonElement>('save-key');
const forgetKeyButton = byId<HTMLButtonElement>('forget-key');
const keyRequestLink = byId<HTMLAnchorElement>('key-request-link');
const inviteDetails = byId<HTMLDetailsElement>('invite-code');
const inviteCodeInput = byId<HTMLInputElement>('invite-code-input');
const inviteCodeError = byId<HTMLParagraphElement>('invite-code-error');
const inviteCodeSubmit = byId<HTMLButtonElement>('invite-code-submit');

const inviteDialog = byId<HTMLDialogElement>('invite-dialog');
const inviteDialogTitle = byId<HTMLHeadingElement>('invite-dialog-title');
const inviteDialogMessage = byId<HTMLParagraphElement>('invite-dialog-message');
const inviteDialogData = byId<HTMLDListElement>('invite-dialog-data');
const inviteResultLabel = byId<HTMLElement>('invite-result-label');
const inviteResultExpires = byId<HTMLElement>('invite-result-expires');
const inviteResultKeyMasked = byId<HTMLElement>('invite-result-key-masked');
const inviteRevealedKey = byId<HTMLInputElement>('invite-revealed-key');
const inviteDialogNote = byId<HTMLParagraphElement>('invite-dialog-note');
const inviteCopyButton = byId<HTMLButtonElement>('invite-copy-button');
const inviteRevealButton = byId<HTMLButtonElement>('invite-reveal-button');
const inviteContinueButton = byId<HTMLButtonElement>('invite-continue-button');
const inviteCloseButton = byId<HTMLButtonElement>('invite-close-button');
const inviteDialogMailto = byId<HTMLAnchorElement>('invite-dialog-mailto');

const form = byId<HTMLFormElement>('aportar-form');
const formSummary = byId<HTMLDivElement>('form-error-summary');
const submitButton = byId<HTMLButtonElement>('submit-button');
const submitStatus = byId<HTMLParagraphElement>('submit-status');

const latInput = byId<HTMLInputElement>('lat');
const lonInput = byId<HTMLInputElement>('lon');
const duplicateWarning = byId<HTMLDivElement>('duplicate-warning');
const duplicateMessage = byId<HTMLParagraphElement>('duplicate-message');
const duplicateList = byId<HTMLUListElement>('duplicate-list');

const speciesSearch = byId<HTMLInputElement>('species-search');
const speciesValue = byId<HTMLInputElement>('species');
const speciesListbox = byId<HTMLUListElement>('species-listbox');
const speciesStatus = byId<HTMLParagraphElement>('species-status');
const speciesResults = byId<HTMLParagraphElement>('species-results');
const commonNameField = byId<HTMLDivElement>('common-name-field');
const commonNameInput = byId<HTMLInputElement>('common_name');
const familyField = byId<HTMLDivElement>('family-field');
const familyInput = byId<HTMLInputElement>('family');
const formSelect = byId<HTMLSelectElement>('form');

const heightInput = byId<HTMLInputElement>('height_m');
const dbhInput = byId<HTMLInputElement>('dbh_cm');
const trunkInput = byId<HTMLInputElement>('trunk_count');
const estadoSelect = byId<HTMLSelectElement>('estado');
const riesgoSelect = byId<HTMLSelectElement>('riesgo');
const emplSelect = byId<HTMLSelectElement>('empl');
const barrioSelect = byId<HTMLSelectElement>('barrio');
const barrioStatus = byId<HTMLParagraphElement>('barrio-status');
const observedAtInput = byId<HTMLInputElement>('observed_at');
const observationSelect = byId<HTMLSelectElement>('observation_source');
const notesInput = byId<HTMLTextAreaElement>('notes');
const notesCount = byId<HTMLSpanElement>('notes-count');

const contributorName = byId<HTMLInputElement>('contributor_name');
const contributorEmail = byId<HTMLInputElement>('contributor_email');
const privacyCheckbox = byId<HTMLInputElement>('privacy_consent');
const licenseCheckbox = byId<HTMLInputElement>('license_consent');

const receiptPanel = byId<HTMLElement>('receipt-panel');
const receiptId = byId<HTMLElement>('receipt-id');
const receiptStatusValue = byId<HTMLElement>('receipt-status-value');
const receiptCreatedAt = byId<HTMLElement>('receipt-created-at');
const receiptToken = byId<HTMLElement>('receipt-token');
const receiptCheckStatus = byId<HTMLButtonElement>('receipt-check-status');
const receiptNewSubmission = byId<HTMLButtonElement>('receipt-new-submission');

const statusForm = byId<HTMLFormElement>('status-form');
const statusIdInput = byId<HTMLInputElement>('status-id');
const statusTokenInput = byId<HTMLInputElement>('status-token');
const statusError = byId<HTMLParagraphElement>('status-error');
const statusResult = byId<HTMLDivElement>('status-result');
const statusButton = byId<HTMLButtonElement>('status-button');

const errorNodes = Array.from(document.querySelectorAll<HTMLElement>('.field-error[data-error-for]'));
const errorNodeByKey = new Map<string, HTMLElement>();
for (const node of errorNodes) {
  const key = node.dataset.errorFor;
  if (key) errorNodeByKey.set(key, node);
}

const inputByKey = new Map<string, HTMLElement>([
  ['apiKey', apiKeyInput],
  ['lat', latInput],
  ['lon', lonInput],
  ['species', speciesSearch],
  ['form', formSelect],
  ['common_name', commonNameInput],
  ['family', familyInput],
  ['height_m', heightInput],
  ['dbh_cm', dbhInput],
  ['trunk_count', trunkInput],
  ['estado', estadoSelect],
  ['riesgo', riesgoSelect],
  ['empl', emplSelect],
  ['barrio', barrioSelect],
  ['observed_at', observedAtInput],
  ['observation_source', observationSelect],
  ['notes', notesInput],
  ['contributor_name', contributorName],
  ['contributor_email', contributorEmail],
  ['privacy_consent', privacyCheckbox],
  ['license_consent', licenseCheckbox],
]);

const UNIDENTIFIED_ENTRY: CatalogSpecies = {
  name: UNIDENTIFIED_SPECIES,
  common: UNIDENTIFIED_SPECIES,
  family: '',
  form: 'Tree',
};
const speciesByName = new Map<string, CatalogSpecies>();
let speciesOptions: CatalogSpecies[] = [UNIDENTIFIED_ENTRY];
let speciesMatches: CatalogSpecies[] = [];
let speciesActiveIndex = -1;
let speciesSelection: CatalogSpecies | null = null;
let idempotency: { fingerprint: string; key: string } | null = null;
let lastReceipt: { id: string; token: string } | null = null;
let inviteApiKey: string | null = null;
let inviteLoading = false;
let inviteReturnFocus: HTMLElement | null = null;
let inviteSequence = 0;
let inviteAbort: AbortController | null = null;
let inviteTimer: number | undefined;
const INVITE_TIMEOUT_MS = 12000;

function setStatus(node: HTMLElement, message: string, state?: 'saved' | 'error'): void {
  node.textContent = message;
  if (state) node.dataset.state = state;
  else delete node.dataset.state;
}

function appendOption(select: HTMLSelectElement, value: string, label: string): void {
  const option = document.createElement('option');
  option.value = value;
  option.textContent = label;
  select.append(option);
}

function populateStaticSelects(): void {
  const estadoFirst = estadoSelect.querySelector('option');
  estadoSelect.replaceChildren();
  if (estadoFirst) estadoSelect.append(estadoFirst);
  for (const value of ENUMS.estado) appendOption(estadoSelect, value, value);

  const riesgoFirst = riesgoSelect.querySelector('option');
  riesgoSelect.replaceChildren();
  if (riesgoFirst) riesgoSelect.append(riesgoFirst);
  for (const value of ENUMS.riesgo) appendOption(riesgoSelect, value, value);

  const emplFirst = emplSelect.querySelector('option');
  emplSelect.replaceChildren();
  if (emplFirst) emplSelect.append(emplFirst);
  for (const value of ENUMS.empl) appendOption(emplSelect, value, stripEmplCode(value));

  const observationFirst = observationSelect.querySelector('option');
  observationSelect.replaceChildren();
  if (observationFirst) observationSelect.append(observationFirst);
  for (const value of ENUMS.observation_source) {
    appendOption(observationSelect, value, OBSERVATION_LABELS[value] ?? value);
  }
}

function loadStoredKey(): void {
  try {
    const stored = sessionStorage.getItem(KEY_STORAGE);
    if (stored) {
      apiKeyInput.value = stored;
      setStatus(apiKeyStatus, 'Clave guardada en esta pestaña.', 'saved');
      return;
    }
  } catch {
    // sessionStorage unavailable
  }
  setStatus(apiKeyStatus, 'Clave no guardada en esta pestaña.');
}

function clearErrors(): void {
  for (const node of errorNodes) node.textContent = '';
  for (const input of inputByKey.values()) input.removeAttribute('aria-invalid');
  formSummary.replaceChildren();
  formSummary.hidden = true;
  statusError.textContent = '';
}

function setFieldError(key: string, message: string): void {
  const node = errorNodeByKey.get(key);
  if (node) node.textContent = message;
  const input = inputByKey.get(key);
  if (input) {
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }
}

function showFormErrors(errors: FormError[], title?: string): void {
  clearErrors();
  for (const error of errors) {
    if (error.key) setFieldError(error.key, error.message);
  }
  const heading = document.createElement('p');
  heading.className = 'notice__title';
  heading.textContent = title ?? 'No se pudo enviar el aporte.';
  const list = document.createElement('ul');
  for (const error of errors) {
    const item = document.createElement('li');
    item.textContent = error.message;
    list.append(item);
  }
  formSummary.append(heading, list);
  formSummary.hidden = false;
  const firstInput = errors.map((error) => inputByKey.get(error.key)).find(Boolean);
  if (firstInput) firstInput.focus();
  else formSummary.focus();
}

function mapApiField(field: string): string {
  if (field === 'contributor.name') return 'contributor_name';
  if (field === 'contributor.email') return 'contributor_email';
  if (field === 'contributor.privacy_consent') return 'privacy_consent';
  if (field === 'contributor') return 'contributor_name';
  return field;
}

function updateNotesCounter(): void {
  notesCount.textContent = `${Array.from(notesInput.value).length}/1000`;
}

function speciesLabel(entry: CatalogSpecies): string {
  if (entry.name === UNIDENTIFIED_SPECIES) return UNIDENTIFIED_SPECIES;
  return entry.common === entry.name ? entry.name : `${entry.common} (${entry.name})`;
}

function selectedSpecies(): CatalogSpecies | undefined {
  return speciesByName.get(speciesValue.value);
}

function applySpeciesSelection(): void {
  const name = speciesValue.value;
  const entry = speciesByName.get(name);
  if (name === UNIDENTIFIED_SPECIES) {
    commonNameField.hidden = true;
    familyField.hidden = true;
    commonNameInput.disabled = true;
    familyInput.disabled = true;
    commonNameInput.value = '';
    familyInput.value = '';
    familyInput.readOnly = false;
    formSelect.disabled = false;
    if (!formSelect.value) formSelect.value = 'Tree';
  } else if (entry) {
    commonNameField.hidden = false;
    familyField.hidden = false;
    commonNameInput.disabled = false;
    familyInput.disabled = false;
    familyInput.value = entry.family;
    familyInput.readOnly = true;
    formSelect.value = entry.form;
    formSelect.disabled = true;
  } else {
    commonNameField.hidden = false;
    familyField.hidden = false;
    commonNameInput.disabled = false;
    familyInput.disabled = false;
    commonNameInput.value = '';
    familyInput.value = '';
    familyInput.readOnly = false;
    formSelect.disabled = false;
  }
}

function closeSpeciesList(restoreLabel: boolean): void {
  speciesListbox.hidden = true;
  speciesSearch.setAttribute('aria-expanded', 'false');
  speciesSearch.removeAttribute('aria-activedescendant');
  speciesActiveIndex = -1;
  if (restoreLabel) {
    const entry = selectedSpecies() ?? speciesSelection;
    if (entry) {
      speciesValue.value = entry.name;
      speciesSearch.value = speciesLabel(entry);
      setFieldError('species', '');
      applySpeciesSelection();
    } else {
      speciesValue.value = '';
      speciesSearch.value = '';
    }
  }
}

function setActiveSpecies(index: number): void {
  const options = Array.from(speciesListbox.querySelectorAll<HTMLLIElement>('[role="option"]'));
  if (options.length === 0) {
    speciesActiveIndex = -1;
    speciesSearch.removeAttribute('aria-activedescendant');
    return;
  }
  const bounded = Math.max(0, Math.min(index, options.length - 1));
  speciesActiveIndex = bounded;
  for (let i = 0; i < options.length; i += 1) {
    const option = options[i];
    const active = i === bounded;
    option.classList.toggle('is-active', active);
    option.setAttribute('aria-selected', String(active));
  }
  const activeOption = options[bounded];
  speciesSearch.setAttribute('aria-activedescendant', activeOption.id);
  if (activeOption.offsetTop < speciesListbox.scrollTop) {
    speciesListbox.scrollTop = activeOption.offsetTop;
  } else if (
    activeOption.offsetTop + activeOption.offsetHeight >
    speciesListbox.scrollTop + speciesListbox.clientHeight
  ) {
    speciesListbox.scrollTop =
      activeOption.offsetTop + activeOption.offsetHeight - speciesListbox.clientHeight;
  }
}

function renderSpeciesOptions(matches: CatalogSpecies[], total: number): void {
  speciesListbox.replaceChildren();
  matches.forEach((entry, index) => {
    const option = document.createElement('li');
    option.id = `species-opt-${index}`;
    option.className = 'combobox-option';
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', 'false');
    if (entry.name === UNIDENTIFIED_SPECIES) {
      const label = document.createElement('span');
      label.className = 'combobox-option__common';
      label.textContent = UNIDENTIFIED_SPECIES;
      option.append(label);
    } else {
      const common = document.createElement('span');
      common.className = 'combobox-option__common';
      common.textContent = entry.common;
      const sci = document.createElement('span');
      sci.className = 'combobox-option__sci';
      sci.textContent = entry.name;
      option.append(common, sci);
      if (entry.family) {
        const family = document.createElement('span');
        family.className = 'combobox-option__family';
        family.textContent = entry.family;
        option.append(family);
      }
    }
    speciesListbox.append(option);
  });
  if (total > matches.length) {
    const note = document.createElement('li');
    note.className = 'combobox-note';
    note.setAttribute('role', 'presentation');
    note.textContent = `Hay ${total} coincidencias; escribe más para acotar la búsqueda.`;
    speciesListbox.append(note);
    speciesResults.textContent = `${total} coincidencias; se muestran las primeras ${matches.length}.`;
  } else if (total === 0) {
    const note = document.createElement('li');
    note.className = 'combobox-note';
    note.setAttribute('role', 'presentation');
    note.textContent = 'Sin coincidencias. Prueba con otro nombre o elige «Sin identificar».';
    speciesListbox.append(note);
    speciesResults.textContent = 'Sin coincidencias.';
  } else {
    speciesResults.textContent = `${total} ${total === 1 ? 'coincidencia' : 'coincidencias'}.`;
  }
  speciesActiveIndex = -1;
  speciesSearch.removeAttribute('aria-activedescendant');
}

function openSpeciesList(query: string): void {
  if (speciesSearch.disabled) return;
  const all = filterSpecies(speciesOptions, query, speciesOptions.length);
  speciesMatches = all.slice(0, SPECIES_RESULT_LIMIT);
  renderSpeciesOptions(speciesMatches, all.length);
  speciesListbox.hidden = false;
  speciesSearch.setAttribute('aria-expanded', 'true');
}

function speciesQueryForCurrentText(): string {
  const entry = selectedSpecies();
  if (entry && speciesSearch.value === speciesLabel(entry)) return '';
  return speciesSearch.value;
}

function selectSpecies(entry: CatalogSpecies): void {
  speciesSelection = entry;
  speciesValue.value = entry.name;
  speciesSearch.value = speciesLabel(entry);
  setFieldError('species', '');
  closeSpeciesList(false);
  applySpeciesSelection();
}

async function loadSpecies(): Promise<void> {
  speciesSearch.disabled = true;
  speciesStatus.textContent = 'Cargando especies…';
  try {
    const response = await fetch('/api/v1/species/index.json');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as { species?: unknown };
    const list = Array.isArray(data.species) ? data.species : [];
    const catalog: CatalogSpecies[] = [];
    speciesByName.clear();
    for (const raw of list) {
      if (typeof raw !== 'object' || raw === null) continue;
      const entry = raw as Record<string, unknown>;
      if (typeof entry.name !== 'string' || entry.name === '') continue;
      const species: CatalogSpecies = {
        name: entry.name,
        common: typeof entry.common === 'string' ? entry.common : entry.name,
        family: typeof entry.family === 'string' ? entry.family : '',
        form: typeof entry.form === 'string' ? entry.form : 'Tree',
      };
      catalog.push(species);
      speciesByName.set(species.name, species);
    }
    speciesByName.set(UNIDENTIFIED_SPECIES, UNIDENTIFIED_ENTRY);
    speciesOptions = [...catalog, UNIDENTIFIED_ENTRY];
    speciesSearch.disabled = false;
    speciesStatus.textContent = '';
  } catch {
    speciesByName.clear();
    speciesByName.set(UNIDENTIFIED_SPECIES, UNIDENTIFIED_ENTRY);
    speciesOptions = [UNIDENTIFIED_ENTRY];
    speciesSearch.disabled = false;
    speciesStatus.textContent =
      'No se pudo cargar el catálogo. Puedes elegir «Sin identificar» y continuar.';
  }
}

async function loadBarrios(): Promise<void> {
  try {
    const response = await fetch('/api/v1/index.json');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as { barrios?: Array<{ name?: unknown }> };
    const names = Array.isArray(data.barrios)
      ? data.barrios
          .map((item) => (typeof item?.name === 'string' ? item.name : ''))
          .filter((name): name is string => name !== '')
      : [];
    for (const name of names) appendOption(barrioSelect, name, formatBarrioLabel(name));
    appendOption(barrioSelect, 'Otro', 'Otro');
    barrioStatus.textContent = '';
  } catch {
    appendOption(barrioSelect, 'Otro', 'Otro');
    barrioStatus.textContent = 'No se pudieron cargar los barrios.';
  }
}

const tileCache = new Map<string, Promise<unknown[]>>();
let duplicateTimer: number | undefined;
let duplicateSequence = 0;

function fetchTile(cell: string): Promise<unknown[]> {
  const cached = tileCache.get(cell);
  if (cached) return cached;
  const request = (async () => {
    const response = await fetch(`/api/v1/tiles/${cell}.json`);
    if (response.status === 404) return [];
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as { trees?: unknown };
    return Array.isArray(data.trees) ? data.trees : [];
  })();
  tileCache.set(cell, request);
  request.catch(() => {
    tileCache.delete(cell);
  });
  return request;
}

function clearDuplicateWarning(): void {
  duplicateWarning.hidden = true;
  duplicateList.replaceChildren();
}

async function checkDuplicates(): Promise<void> {
  const sequence = ++duplicateSequence;
  const latText = latInput.value.trim();
  const lonText = lonInput.value.trim();
  const lat = Number(latText);
  const lon = Number(lonText);
  if (
    latText === '' ||
    lonText === '' ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < MIN_LAT ||
    lat > MAX_LAT ||
    lon < MIN_LON ||
    lon > MAX_LON
  ) {
    clearDuplicateWarning();
    return;
  }
  const cell = cellFor(lat, lon);
  if (!cell) {
    clearDuplicateWarning();
    return;
  }
  const results = await Promise.all(
    neighborCells(cell).map(async (candidate) => {
      try {
        return { ok: true as const, trees: await fetchTile(candidate) };
      } catch {
        return { ok: false as const, trees: [] as unknown[] };
      }
    }),
  );
  if (sequence !== duplicateSequence) return;
  const tileCheckFailed = results.some((result) => !result.ok);
  const allTrees = results.flatMap((result) => result.trees);
  const nearby = findNearbyTrees(allTrees, lat, lon, DUPLICATE_WARNING_METERS);
  duplicateList.replaceChildren();
  if (!tileCheckFailed && nearby.length === 0) {
    clearDuplicateWarning();
    return;
  }
  duplicateMessage.textContent = tileCheckFailed
    ? 'No se pudo verificar si ya existe un árbol cercano.'
    : 'Posible duplicado. Un moderador lo revisará.';
  for (const tree of nearby) {
    const item = document.createElement('li');
    const idSpan = document.createElement('span');
    idSpan.className = 'duplicate-list__id';
    idSpan.textContent = tree.id;
    const nameSpan = document.createElement('span');
    nameSpan.textContent = tree.cn || tree.sp || 'Sin identificar';
    const distanceSpan = document.createElement('span');
    distanceSpan.className = 'duplicate-list__distance';
    distanceSpan.textContent = `${tree.distanceMeters.toFixed(1)} m`;
    item.append(idSpan, ' ', nameSpan, ' ', distanceSpan);
    duplicateList.append(item);
  }
  duplicateWarning.hidden = false;
}

function scheduleDuplicateCheck(): void {
  duplicateSequence += 1;
  clearDuplicateWarning();
  if (duplicateTimer !== undefined) window.clearTimeout(duplicateTimer);
  duplicateTimer = window.setTimeout(() => {
    duplicateTimer = undefined;
    void checkDuplicates();
  }, 350);
}

function readFormValues(): SubmissionFormValues {
  return {
    lat: latInput.value,
    lon: lonInput.value,
    species: speciesValue.value,
    form: formSelect.value,
    common_name: commonNameField.hidden ? '' : commonNameInput.value,
    family: familyField.hidden ? '' : familyInput.value,
    height_m: heightInput.value,
    dbh_cm: dbhInput.value,
    trunk_count: trunkInput.value,
    estado: estadoSelect.value,
    riesgo: riesgoSelect.value,
    empl: emplSelect.value,
    barrio: barrioSelect.value,
    observed_at: observedAtInput.value,
    observation_source: observationSelect.value,
    notes: notesInput.value,
    contributor_name: contributorName.value,
    contributor_email: contributorEmail.value,
    privacy_consent: privacyCheckbox.checked,
    license_consent: licenseCheckbox.checked,
  };
}

function validateClient(values: SubmissionFormValues, apiKey: string): FormError[] {
  const errors: FormError[] = [];
  if (apiKey.trim() === '') {
    errors.push({ key: 'apiKey', message: 'Introduce tu clave de invitación.' });
  }
  const checkCoordinate = (key: 'lat' | 'lon', raw: string, min: number, max: number, label: string) => {
    if (raw.trim() === '') {
      errors.push({ key, message: `${label} es obligatoria.` });
      return;
    }
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      errors.push({ key, message: `${label} debe ser un número.` });
      return;
    }
    if (Math.abs(value * 1e6 - Math.round(value * 1e6)) > 1e-6) {
      errors.push({ key, message: `${label} admite máximo 6 decimales.` });
    }
    if (value < min || value > max) {
      errors.push({ key, message: `${label} debe estar entre ${min} y ${max}.` });
    }
  };
  checkCoordinate('lat', String(values.lat ?? ''), MIN_LAT, MAX_LAT, 'La latitud');
  checkCoordinate('lon', String(values.lon ?? ''), MIN_LON, MAX_LON, 'La longitud');
  if (!values.species) errors.push({ key: 'species', message: 'Elige una especie o «Sin identificar».' });
  if (!values.form) errors.push({ key: 'form', message: 'Elige la forma de vida.' });

  const optionalRange = (key: string, raw: string | number | undefined, min: number, max: number, label: string, integer = false) => {
    const text = String(raw ?? '').trim();
    if (text === '') return;
    const value = Number(text);
    if (!Number.isFinite(value) || (integer && !Number.isInteger(value)) || value < min || value > max) {
      errors.push({
        key,
        message: integer
          ? `${label} debe ser un entero entre ${min} y ${max}.`
          : `${label} debe estar entre ${min} y ${max}.`,
      });
    }
  };
  optionalRange('height_m', values.height_m, 0.5, 60, 'La altura');
  optionalRange('dbh_cm', values.dbh_cm, 1, 500, 'El DAP');
  optionalRange('trunk_count', values.trunk_count, 1, 20, 'El número de fustes', true);

  const observedAt = String(values.observed_at ?? '').trim();
  if (observedAt !== '' && !/^\d{4}-\d{2}(-\d{2})?$/.test(observedAt)) {
    errors.push({ key: 'observed_at', message: 'Usa el formato AAAA-MM o AAAA-MM-DD.' });
  }
  if (Array.from(String(values.notes ?? '')).length > 1000) {
    errors.push({ key: 'notes', message: 'Las notas no pueden superar 1000 caracteres.' });
  }

  const name = String(values.contributor_name ?? '').trim();
  const email = String(values.contributor_email ?? '').trim();
  if (Array.from(name).length > 80) {
    errors.push({ key: 'contributor_name', message: 'El nombre no puede superar 80 caracteres.' });
  }
  if (email !== '' && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    errors.push({ key: 'contributor_email', message: 'Escribe un correo válido.' });
  }
  if ((name !== '' || email !== '') && !values.privacy_consent) {
    errors.push({
      key: 'privacy_consent',
      message: 'Marca el consentimiento para tratar tu nombre o correo.',
    });
  }
  if (!values.license_consent) {
    errors.push({ key: 'license_consent', message: 'Debes aceptar la licencia CC BY 4.0.' });
  }
  return errors;
}

function formatWait(retryAfter: string | null): string {
  if (retryAfter === null) return 'unos minutos';
  const seconds = Number(retryAfter);
  if (!Number.isFinite(seconds) || seconds <= 0) return 'unos segundos';
  const rounded = Math.ceil(seconds);
  if (rounded < 60) return `${rounded} s`;
  const minutes = Math.floor(rounded / 60);
  const remaining = rounded % 60;
  return remaining > 0 ? `${minutes} min ${remaining} s` : `${minutes} min`;
}

function describeSubmissionProblem(status: number, code: string, title: string, detail: string, retryAfter: string | null): string {
  if (status === 401) return 'La clave de invitación no es válida, expiró o fue revocada. Revísala e inténtalo de nuevo.';
  if (status === 403) return 'La clave no tiene permiso para enviar aportes.';
  if (status === 409 && code === 'idempotency_conflict') {
    return 'Ya se intentó enviar este mismo aporte con otro contenido. Modifica el formulario e inténtalo de nuevo.';
  }
  if (status === 413) return 'El envío supera el tamaño máximo permitido (16 KB).';
  if (status === 415) return 'El servidor rechazó el formato del envío.';
  if (status === 429) return `Demasiadas peticiones. Reintenta en ${formatWait(retryAfter)}.`;
  if (status === 503) {
    return `Se alcanzó el cupo diario de aportes. Reintenta en ${formatWait(retryAfter)} (el cupo se renueva a medianoche UTC).`;
  }
  if (status === 422) return title || 'La solicitud no pasó la validación.';
  if (status >= 500) return 'Error interno del servidor. Inténtalo más tarde.';
  return detail || title || `Error HTTP ${status}.`;
}

function randomUuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function showReceipt(data: Record<string, unknown>, replayed: boolean): void {
  const id = typeof data.id === 'string' ? data.id : '';
  const token = typeof data.receipt_token === 'string' ? data.receipt_token : '';
  receiptId.textContent = id;
  receiptStatusValue.textContent = STATUS_LABELS[String(data.status ?? '')] ?? String(data.status ?? '');
  receiptCreatedAt.textContent = typeof data.created_at === 'string' ? data.created_at : '';
  receiptToken.textContent =
    token || (replayed ? 'No se muestra de nuevo en un reintento' : 'No disponible');
  lastReceipt = { id, token };
  receiptCheckStatus.disabled = token === '';
  receiptPanel.hidden = false;
  receiptPanel.focus();
  setStatus(submitStatus, replayed ? 'Este aporte ya se había recibido; no se creó otro.' : '');
  if (replayed) submitStatus.dataset.state = 'saved';
}

async function submitForm(event: Event): Promise<void> {
  event.preventDefault();
  clearErrors();
  setStatus(submitStatus, '');

  const values = readFormValues();
  const apiKey = apiKeyInput.value.trim();
  const clientErrors = validateClient(values, apiKey);
  if (clientErrors.length > 0) {
    showFormErrors(clientErrors, 'Revisa los campos marcados antes de enviar.');
    setStatus(submitStatus, 'No se envió el aporte: corrige los campos marcados.', 'error');
    return;
  }

  const payload = buildSubmissionPayload(values);
  const fingerprint = payloadFingerprint(payload);
  if (!idempotency || idempotency.fingerprint !== fingerprint) {
    idempotency = { fingerprint, key: randomUuid() };
  }

  submitButton.disabled = true;
  form.setAttribute('aria-busy', 'true');
  setStatus(submitStatus, 'Enviando aporte…');

  try {
    const response = await fetch('/api/v1/submissions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotency.key,
      },
      body: JSON.stringify(payload),
    });
    let data: Record<string, unknown> = {};
    try {
      data = (await response.json()) as Record<string, unknown>;
    } catch {
      data = {};
    }
    if (response.status === 201 || response.status === 200) {
      showReceipt(data, response.status === 200);
      return;
    }
    const code = typeof data.code === 'string' ? data.code : '';
    const title = typeof data.title === 'string' ? data.title : '';
    const detail = typeof data.detail === 'string' ? data.detail : '';
    const retryAfter = response.headers.get('Retry-After');
    const fieldErrors: FormError[] = Array.isArray(data.errors)
      ? (data.errors as Array<Record<string, unknown>>).map((item) => ({
          key: mapApiField(typeof item.field === 'string' ? item.field : ''),
          message: typeof item.message === 'string' ? item.message : 'Valor inválido.',
        }))
      : [];
    const general = describeSubmissionProblem(response.status, code, title, detail, retryAfter);
    if (response.status === 401) {
      showFormErrors([{ key: 'apiKey', message: general }, ...fieldErrors], 'Clave de invitación inválida');
    } else if (fieldErrors.length > 0) {
      showFormErrors(fieldErrors, general);
    } else {
      showFormErrors([{ key: '', message: general }], code === 'daily_cap_reached' ? 'Cupo diario alcanzado' : 'No se pudo enviar el aporte');
    }
    setStatus(submitStatus, 'No se envió el aporte.', 'error');
  } catch {
    showFormErrors(
      [{ key: '', message: 'No se pudo conectar con el servidor. Revisa tu conexión e inténtalo de nuevo.' }],
      'Sin conexión',
    );
    setStatus(submitStatus, 'No se pudo conectar con el servidor.', 'error');
  } finally {
    submitButton.disabled = false;
    form.removeAttribute('aria-busy');
  }
}

function appendDataRow(list: HTMLDListElement, label: string, value: string): void {
  const dt = document.createElement('dt');
  dt.textContent = label;
  const dd = document.createElement('dd');
  dd.textContent = value;
  list.append(dt, dd);
}

function renderStatus(data: Record<string, unknown>): void {
  statusResult.replaceChildren();
  const heading = document.createElement('h3');
  heading.textContent = 'Estado del aporte';
  const list = document.createElement('dl');
  list.className = 'receipt-data';
  appendDataRow(list, 'ID', String(data.id ?? ''));
  appendDataRow(list, 'Estado', STATUS_LABELS[String(data.status ?? '')] ?? String(data.status ?? ''));
  appendDataRow(list, 'Especie', String(data.species ?? ''));
  if (typeof data.lat === 'number' && typeof data.lon === 'number') {
    appendDataRow(list, 'Coordenadas', `${data.lat}, ${data.lon}`);
  }
  appendDataRow(list, 'Creado', String(data.created_at ?? ''));
  appendDataRow(list, 'Actualizado', String(data.updated_at ?? ''));
  if (data.review_reason) {
    const reason = String(data.review_reason);
    appendDataRow(list, 'Motivo de revisión', REVIEW_REASON_LABELS[reason] ?? reason);
  }
  if (data.review_note) appendDataRow(list, 'Nota de revisión', String(data.review_note));
  statusResult.append(heading, list);
  statusResult.focus();
}

function describeStatusProblem(status: number, data: Record<string, unknown>, retryAfter: string | null): string {
  if (status === 401) return 'No se pudo autenticar la consulta: el token de recibo no es válido.';
  if (status === 404) return 'No se encontró el aporte o el token de recibo no corresponde.';
  if (status === 429) return `Demasiadas consultas. Reintenta en ${formatWait(retryAfter)}.`;
  if (status === 400) return typeof data.detail === 'string' ? data.detail : 'Revisa el ID del aporte.';
  return typeof data.detail === 'string' && data.detail !== ''
    ? data.detail
    : 'No se pudo consultar el estado del aporte.';
}

async function lookupStatus(): Promise<void> {
  statusError.textContent = '';
  statusResult.replaceChildren();
  const id = statusIdInput.value.trim();
  const token = statusTokenInput.value.trim();
  if (id === '') statusError.textContent = 'Escribe el ID del aporte.';
  if (token === '') statusError.textContent = 'Escribe el token de recibo.';
  if (statusError.textContent) {
    (id === '' ? statusIdInput : statusTokenInput).focus();
    return;
  }
  statusButton.disabled = true;
  try {
    const response = await fetch(`/api/v1/submissions/${encodeURIComponent(id)}`, {
      headers: { 'X-Receipt-Token': token },
    });
    let data: Record<string, unknown> = {};
    try {
      data = (await response.json()) as Record<string, unknown>;
    } catch {
      data = {};
    }
    if (response.ok) {
      renderStatus(data);
    } else {
      statusError.textContent = describeStatusProblem(response.status, data, response.headers.get('Retry-After'));
      statusError.focus();
    }
  } catch {
    statusError.textContent = 'No se pudo conectar con el servidor. Revisa tu conexión e inténtalo de nuevo.';
  } finally {
    statusButton.disabled = false;
  }
}

function saveKey(): void {
  const value = apiKeyInput.value.trim();
  if (value === '') {
    setStatus(apiKeyStatus, 'Escribe una clave antes de guardar.', 'error');
    setFieldError('apiKey', 'Introduce tu clave de invitación.');
    apiKeyInput.focus();
    return;
  }
  setFieldError('apiKey', '');
  try {
    sessionStorage.setItem(KEY_STORAGE, value);
    setStatus(apiKeyStatus, 'Clave guardada en esta pestaña.', 'saved');
  } catch {
    setStatus(apiKeyStatus, 'No se pudo guardar la clave en esta pestaña.', 'error');
  }
}

function forgetKey(): void {
  try {
    sessionStorage.removeItem(KEY_STORAGE);
  } catch {
    // ignore
  }
  apiKeyInput.value = '';
  setFieldError('apiKey', '');
  setStatus(apiKeyStatus, 'Clave no guardada en esta pestaña.');
}

function formatInviteExpiry(value: unknown): string {
  if (typeof value !== 'string' || value === '') return 'Sin dato';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return date.toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return value;
  }
}

function stripInvitationHash(): void {
  if (window.location.hash === '') return;
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
}

function showInviteDialog(): void {
  inviteReturnFocus =
    document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : apiKeyInput;
  if (typeof inviteDialog.showModal === 'function') {
    if (!inviteDialog.open) {
      try {
        inviteDialog.showModal();
      } catch {
        inviteDialog.setAttribute('open', '');
      }
    }
  } else {
    inviteDialog.setAttribute('open', '');
  }
}

function cancelInviteExchange(): void {
  inviteSequence += 1;
  if (inviteTimer !== undefined) {
    window.clearTimeout(inviteTimer);
    inviteTimer = undefined;
  }
  if (inviteAbort) {
    const controller = inviteAbort;
    inviteAbort = null;
    controller.abort();
  }
}

function closeInviteDialog(): void {
  cancelInviteExchange();
  if (typeof inviteDialog.close === 'function' && inviteDialog.open) {
    try {
      inviteDialog.close();
      return;
    } catch {
      // fall through to manual close
    }
  }
  inviteDialog.removeAttribute('open');
  handleInviteDialogClosed();
}

function resetInviteReveal(): void {
  inviteRevealedKey.hidden = true;
  inviteRevealedKey.value = '';
  inviteRevealButton.setAttribute('aria-pressed', 'false');
  inviteRevealButton.textContent = 'Mostrar clave';
}

function handleInviteDialogClosed(): void {
  cancelInviteExchange();
  inviteLoading = false;
  inviteApiKey = null;
  inviteDialog.removeAttribute('aria-busy');
  inviteDialogData.hidden = true;
  inviteDialogNote.textContent = '';
  inviteCopyButton.hidden = true;
  inviteRevealButton.hidden = true;
  inviteContinueButton.hidden = true;
  inviteCloseButton.hidden = true;
  resetInviteReveal();
  const target = inviteReturnFocus;
  inviteReturnFocus = null;
  if (target && document.contains(target)) target.focus();
  else apiKeyInput.focus();
}

function setInviteLoadingState(): void {
  inviteLoading = true;
  inviteDialog.setAttribute('aria-busy', 'true');
  inviteDialogTitle.textContent = 'Canjear invitación';
  inviteDialogMessage.textContent = 'Canjeando invitación…';
  inviteDialogData.hidden = true;
  inviteDialogNote.textContent = '';
  inviteCopyButton.hidden = true;
  inviteRevealButton.hidden = true;
  inviteContinueButton.hidden = true;
  inviteCloseButton.hidden = false;
  inviteCloseButton.textContent = 'Cerrar';
  resetInviteReveal();
  showInviteDialog();
  inviteDialog.focus();
}

function setInviteErrorState(message: string): void {
  inviteLoading = false;
  inviteDialog.removeAttribute('aria-busy');
  inviteDialogTitle.textContent = 'No se pudo canjear la invitación';
  inviteDialogMessage.textContent = message;
  inviteDialogData.hidden = true;
  inviteDialogNote.textContent = '';
  inviteCopyButton.hidden = true;
  inviteRevealButton.hidden = true;
  inviteContinueButton.hidden = true;
  inviteCloseButton.hidden = false;
  resetInviteReveal();
  inviteCloseButton.focus();
}

function setInviteSuccessState(
  data: Record<string, unknown>,
  copied: boolean,
  savedInTab: boolean,
): void {
  inviteLoading = false;
  inviteDialog.removeAttribute('aria-busy');
  const keyId = typeof data.key_id === 'string' ? data.key_id : '';
  const label = typeof data.label === 'string' ? data.label : 'Sin etiqueta';
  inviteDialogTitle.textContent = 'Invitación canjeada';
  const suffix = ' Guárdala: no se vuelve a mostrar.';
  if (savedInTab) {
    inviteDialogMessage.textContent = copied
      ? `La clave quedó guardada en esta pestaña y copiada al portapapeles.${suffix}`
      : `La clave quedó guardada en esta pestaña. Pulsa «Mostrar clave» para verla y copiarla.${suffix}`;
  } else {
    inviteDialogMessage.textContent = copied
      ? `La clave quedó copiada al portapapeles, pero no se pudo guardar en esta pestaña.${suffix}`
      : `No se pudo guardar la clave en esta pestaña. Pulsa «Mostrar clave» para verla y copiarla.${suffix}`;
  }
  inviteResultLabel.textContent = label;
  inviteResultExpires.textContent = formatInviteExpiry(data.expires_at);
  inviteResultKeyMasked.textContent = keyId ? `aabq_prod_${keyId.slice(0, 4)}…` : 'Guardada en esta pestaña';
  inviteDialogData.hidden = false;
  inviteDialogNote.textContent = '';
  inviteCopyButton.hidden = false;
  inviteCopyButton.textContent = 'Copiar clave';
  inviteRevealButton.hidden = false;
  inviteContinueButton.hidden = false;
  inviteCloseButton.hidden = true;
  resetInviteReveal();
  if (copied) inviteCopyButton.focus();
  else inviteRevealButton.focus();
}

function setInviteRevealed(show: boolean): void {
  if (show) {
    if (!inviteApiKey) return;
    inviteRevealedKey.value = inviteApiKey;
    inviteRevealedKey.hidden = false;
    inviteRevealButton.setAttribute('aria-pressed', 'true');
    inviteRevealButton.textContent = 'Ocultar clave';
    inviteRevealedKey.focus();
    inviteRevealedKey.select();
  } else {
    resetInviteReveal();
    inviteRevealButton.focus();
  }
}

async function copyInviteKey(): Promise<void> {
  const key = inviteApiKey;
  if (!key || !inviteDialog.open) {
    inviteDialogNote.textContent = 'La clave ya no está disponible en esta ventana.';
    return;
  }
  const sequence = inviteSequence;
  try {
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
      throw new Error('clipboard unavailable');
    }
    await navigator.clipboard.writeText(key);
    if (sequence !== inviteSequence || !inviteDialog.open) return;
    inviteDialogNote.textContent = 'Clave copiada al portapapeles.';
    inviteCopyButton.textContent = 'Copiada';
  } catch {
    if (sequence !== inviteSequence || !inviteDialog.open) return;
    setInviteRevealed(true);
    inviteDialogNote.textContent =
      'No se pudo copiar automáticamente. La clave está seleccionada: cópiala con Ctrl+C.';
  }
}

async function exchangeInvitation(rawToken: string, fromDetails = false): Promise<void> {
  const token = normalizeInvitationCode(rawToken);
  if (!token) {
    if (fromDetails) {
      inviteCodeError.textContent = 'Escribe un código de invitación válido.';
      inviteCodeInput.setAttribute('aria-invalid', 'true');
      inviteCodeInput.focus();
    }
    return;
  }
  inviteCodeError.textContent = '';
  inviteCodeInput.removeAttribute('aria-invalid');

  cancelInviteExchange();
  const sequence = inviteSequence;
  const controller = new AbortController();
  inviteAbort = controller;
  const timer = window.setTimeout(() => controller.abort(), INVITE_TIMEOUT_MS);
  inviteTimer = timer;
  setInviteLoadingState();

  try {
    let response: Response;
    try {
      response = await fetch('/api/v1/invitations/exchange', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ token }),
        signal: controller.signal,
      });
    } catch {
      if (sequence !== inviteSequence || !inviteDialog.open) return;
      stripInvitationHash();
      setInviteErrorState('No se pudo canjear la invitación. Inténtalo de nuevo.');
      return;
    }
    if (sequence !== inviteSequence || !inviteDialog.open) return;

    let data: Record<string, unknown> = {};
    try {
      data = (await response.json()) as Record<string, unknown>;
    } catch {
      data = {};
    }
    if (sequence !== inviteSequence || !inviteDialog.open) return;

    if (response.status === 201 || response.status === 200) {
      const apiKey = typeof data.api_key === 'string' ? data.api_key : '';
      if (apiKey === '') {
        stripInvitationHash();
        setInviteErrorState('No se pudo obtener la clave. Inténtalo de nuevo o solicítala por correo.');
        return;
      }
      inviteApiKey = apiKey;
      let savedInTab = true;
      try {
        sessionStorage.setItem(KEY_STORAGE, apiKey);
      } catch {
        savedInTab = false;
      }
      apiKeyInput.value = apiKey;
      setFieldError('apiKey', '');
      if (savedInTab) setStatus(apiKeyStatus, 'Clave guardada en esta pestaña.', 'saved');
      else setStatus(apiKeyStatus, 'No se pudo guardar la clave en esta pestaña.', 'error');
      if (fromDetails) {
        inviteDetails.open = false;
        inviteCodeInput.value = '';
      }
      stripInvitationHash();
      let copied = false;
      if (sequence === inviteSequence && inviteDialog.open) {
        try {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(apiKey);
            copied = true;
          }
        } catch {
          copied = false;
        }
      }
      if (sequence !== inviteSequence || !inviteDialog.open) return;
      setInviteSuccessState(data, copied, savedInTab);
      return;
    }

    stripInvitationHash();
    const detail = typeof data.detail === 'string' ? data.detail : '';
    const title = typeof data.title === 'string' ? data.title : '';
    if (response.status === 404) {
      setInviteErrorState('La invitación no es válida, ya se usó o expiró.');
    } else if (response.status === 429) {
      setInviteErrorState(`Demasiadas peticiones. Reintenta en ${formatWait(response.headers.get('Retry-After'))}.`);
    } else if (response.status === 422) {
      setInviteErrorState(detail || 'El código de invitación no es válido.');
    } else if (response.status >= 500) {
      setInviteErrorState('Error interno del servidor. Inténtalo más tarde.');
    } else {
      setInviteErrorState(detail || title || 'No se pudo canjear la invitación.');
    }
  } finally {
    window.clearTimeout(timer);
    if (inviteTimer === timer) inviteTimer = undefined;
    if (inviteAbort === controller) inviteAbort = null;
  }
}

function wireInvitationUi(): void {
  keyRequestLink.href = buildKeyRequestMailto();
  inviteDialogMailto.href = buildKeyRequestMailto();

  inviteCodeInput.addEventListener('input', () => {
    inviteCodeError.textContent = '';
    inviteCodeInput.removeAttribute('aria-invalid');
  });
  inviteCodeSubmit.addEventListener('click', () => {
    const code = inviteCodeInput.value;
    if (!normalizeInvitationCode(code)) {
      inviteCodeError.textContent = 'Escribe un código de invitación válido.';
      inviteCodeInput.setAttribute('aria-invalid', 'true');
      inviteCodeInput.focus();
      return;
    }
    void exchangeInvitation(code, true);
  });
  inviteCodeInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      inviteCodeSubmit.click();
    }
  });

  inviteDialog.addEventListener('close', () => {
    handleInviteDialogClosed();
  });
  inviteCopyButton.addEventListener('click', () => {
    void copyInviteKey();
  });
  inviteRevealButton.addEventListener('click', () => {
    const isRevealed = inviteRevealButton.getAttribute('aria-pressed') === 'true';
    setInviteRevealed(!isRevealed);
  });
  inviteContinueButton.addEventListener('click', () => {
    inviteReturnFocus = latInput;
    closeInviteDialog();
  });
  inviteCloseButton.addEventListener('click', () => {
    closeInviteDialog();
  });
}

function initInvitationFromHash(): void {
  const hash = window.location.hash;
  if (hash === '') return;
  const token = parseInvitationHash(hash);
  if (token) {
    stripInvitationHash();
    void exchangeInvitation(token);
    return;
  }
  if (hash.toLowerCase().includes('invitacion')) stripInvitationHash();
}

function wireSpeciesCombobox(): void {
  speciesSearch.addEventListener('focus', () => {
    if (speciesSearch.disabled) return;
    openSpeciesList(speciesQueryForCurrentText());
  });

  speciesSearch.addEventListener('input', () => {
    speciesValue.value = '';
    setFieldError('species', '');
    applySpeciesSelection();
    openSpeciesList(speciesSearch.value);
  });

  speciesSearch.addEventListener('keydown', (event) => {
    if (speciesSearch.disabled) return;
    const open = !speciesListbox.hidden;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) {
        openSpeciesList(speciesQueryForCurrentText());
        if (speciesMatches.length > 0) setActiveSpecies(0);
      } else if (speciesMatches.length > 0) {
        setActiveSpecies(speciesActiveIndex < 0 ? 0 : speciesActiveIndex + 1);
      }
    } else if (event.key === 'ArrowUp') {
      if (!open) return;
      event.preventDefault();
      if (speciesMatches.length > 0) setActiveSpecies(Math.max(0, speciesActiveIndex - 1));
    } else if (event.key === 'Enter') {
      if (!open) return;
      event.preventDefault();
      const index = speciesActiveIndex >= 0 ? speciesActiveIndex : speciesMatches.length === 1 ? 0 : -1;
      if (index >= 0 && speciesMatches[index]) selectSpecies(speciesMatches[index]);
      else closeSpeciesList(false);
    } else if (event.key === 'Escape') {
      if (!open) return;
      event.preventDefault();
      closeSpeciesList(true);
    } else if (event.key === 'Tab') {
      closeSpeciesList(false);
    } else if (event.key === 'Home') {
      if (!open) return;
      event.preventDefault();
      if (speciesMatches.length > 0) setActiveSpecies(0);
    } else if (event.key === 'End') {
      if (!open) return;
      event.preventDefault();
      if (speciesMatches.length > 0) setActiveSpecies(speciesMatches.length - 1);
    }
  });

  speciesSearch.addEventListener('blur', () => {
    closeSpeciesList(false);
  });

  speciesListbox.addEventListener('pointerdown', (event) => {
    event.preventDefault();
  });

  speciesListbox.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    const option = target?.closest<HTMLLIElement>('[role="option"]');
    if (!option) return;
    const index = Number(option.id.replace('species-opt-', ''));
    const entry = speciesMatches[index];
    if (entry) selectSpecies(entry);
    speciesSearch.focus();
  });
}

function wireEvents(): void {
  saveKeyButton.addEventListener('click', saveKey);
  forgetKeyButton.addEventListener('click', forgetKey);
  form.addEventListener('submit', (event) => {
    void submitForm(event);
  });
  statusForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void lookupStatus();
  });

  wireInvitationUi();
  wireSpeciesCombobox();
  latInput.addEventListener('input', scheduleDuplicateCheck);
  lonInput.addEventListener('input', scheduleDuplicateCheck);
  notesInput.addEventListener('input', updateNotesCounter);

  form.addEventListener('reset', () => {
    window.setTimeout(() => {
      clearErrors();
      clearDuplicateWarning();
      duplicateSequence += 1;
      idempotency = null;
      setStatus(submitStatus, '');
      speciesSelection = null;
      speciesSearch.value = '';
      speciesValue.value = '';
      closeSpeciesList(false);
      applySpeciesSelection();
      updateNotesCounter();
      latInput.focus();
    }, 0);
  });

  receiptCheckStatus.addEventListener('click', () => {
    if (!lastReceipt || !lastReceipt.token) return;
    statusIdInput.value = lastReceipt.id;
    statusTokenInput.value = lastReceipt.token;
    void lookupStatus();
  });
  receiptNewSubmission.addEventListener('click', () => {
    form.reset();
  });
}

function init(): void {
  initTheme();
  populateStaticSelects();
  wireEvents();
  loadStoredKey();
  updateNotesCounter();
  initInvitationFromHash();
  void loadSpecies();
  void loadBarrios();
}

init();
