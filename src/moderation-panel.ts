import {
  DUPLICATE_WARNING_METERS,
  cellFor,
  findNearbyTrees,
  formatBarrioLabel,
  neighborCells,
  stripEmplCode,
  type NearbyTree,
} from './aportar-logic';
import {
  ESTADO_LABELS,
  FORM_LABELS,
  OBSERVATION_LABELS,
  ORIGIN_LABELS,
  REASON_LABELS,
  RIESGO_LABELS,
  PanelApiError,
  actorLabel,
  apiFetch,
  clear,
  eventLabel,
  formatCoord,
  formatDateTime,
  h,
  reasonLabel,
  setStatus,
  statusLabel,
  type SessionInfo,
} from './panel-common';

export interface ModerationController {
  refresh(): Promise<void>;
}

interface QueueItem {
  id: string;
  status: string;
  species: string;
  common_name?: string | null;
  barrio?: string | null;
  created_at: string;
  updated_at?: string;
}

interface QueueResponse {
  items: QueueItem[];
  next_cursor: string | null;
}

interface EventItem {
  id: number;
  event: string;
  actor: string;
  at: string;
  data?: Record<string, unknown> | null;
}

const FILTERS: Array<{ value: string; label: string }> = [
  { value: 'pending', label: 'Pendientes' },
  { value: 'all', label: 'Todas' },
  { value: 'approved', label: 'Aprobadas' },
  { value: 'rejected', label: 'Rechazadas' },
  { value: 'duplicate', label: 'Duplicadas' },
  { value: 'withdrawn', label: 'Retiradas' },
];

const DUPLICATE_ID_RE = /^(?:AP-\d{8}-\d{6}|BAQ-[A-Za-z0-9-]+|BV-[A-Za-z0-9-]+)$/;

function detailRow(list: HTMLDListElement, label: string, value: string | Node): void {
  list.append(h('dt', { text: label }));
  const dd = h('dd');
  if (typeof value === 'string') dd.textContent = value;
  else dd.append(value);
  list.append(dd);
}

function formatMeters(value: number): string {
  return `${value.toFixed(1)} m`;
}

function stringValue(value: unknown, fallback = 'Sin dato'): string {
  return typeof value === 'string' && value.trim() !== '' ? value : fallback;
}

function barrioValue(value: unknown, fallback = 'Sin barrio'): string {
  const text = stringValue(value, fallback);
  return text === 'Sin barrio' || text === 'Sin dato' ? text : formatBarrioLabel(text);
}

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && value !== 'Sin dato';
}

function optionalDetailRow(list: HTMLDListElement, label: string, value: string | null | undefined): void {
  if (!hasText(value)) return;
  detailRow(list, label, value);
}

function optionalNumberRow(
  list: HTMLDListElement,
  label: string,
  value: unknown,
  suffix: string,
): void {
  if (typeof value === 'number' && Number.isFinite(value)) {
    detailRow(list, label, suffix ? `${value} ${suffix}` : String(value));
  }
}

export function initModerationPanel(options: {
  root: HTMLElement;
  session: SessionInfo;
  initialSelectedId?: string | null;
  syncHash?: boolean;
}): ModerationController {
  const { root, session, syncHash = false } = options;
  const canWrite = session.scopes.includes('moderation:write');
  const canContact = session.scopes.includes('submissions:contact');

  let filter = 'pending';
  let items: QueueItem[] = [];
  let nextCursor: string | null = null;
  let selectedId: string | null = options.initialSelectedId ?? null;
  let listLoading = false;
  let listError = '';
  let listSequence = 0;
  let detailSequence = 0;
  let busy = false;

  clear(root);

  const filterSelect = h('select', {
    attrs: { id: 'mod-status-filter', 'aria-label': 'Filtrar aportes por estado' },
    children: FILTERS.map((item) => h('option', { text: item.label, attrs: { value: item.value } })),
  });
  filterSelect.value = filter;
  const refreshButton = h('button', {
    className: 'btn btn--ghost',
    text: 'Actualizar',
    attrs: { type: 'button', id: 'mod-refresh' },
  });
  const listStatus = h('p', {
    className: 'panel-status',
    attrs: { id: 'mod-list-status', role: 'status', 'aria-live': 'polite' },
  });
  const listNode = h('ul', { className: 'queue-list', attrs: { id: 'mod-queue' } });
  const loadMoreButton = h('button', {
    className: 'btn btn--ghost',
    text: 'Cargar más',
    attrs: { type: 'button', id: 'mod-load-more', hidden: true },
  });
  const listPane = h('section', {
    className: 'mod-pane mod-list-pane',
    attrs: { 'aria-labelledby': 'mod-queue-title' },
    children: [
      h('div', {
        className: 'mod-toolbar',
        children: [
          h('div', { className: 'field field--inline' }, [
            h('label', { text: 'Estado', attrs: { for: 'mod-status-filter' } }),
            filterSelect,
          ]),
          refreshButton,
        ],
      }),
      listStatus,
      listNode,
      loadMoreButton,
    ],
  });

  const backButton = h('button', {
    className: 'btn btn--ghost mod-back',
    text: 'Volver a la lista',
    attrs: { type: 'button', id: 'mod-back' },
  });
  const detailNode = h('article', {
    className: 'mod-detail',
    attrs: { id: 'mod-detail', tabindex: '-1', 'aria-live': 'polite' },
  });
  const detailPane = h('section', {
    className: 'mod-pane mod-detail-pane',
    attrs: { 'aria-label': 'Detalle del aporte' },
    children: [backButton, detailNode],
  });

  const layout = h('div', { className: 'mod-layout', children: [listPane, detailPane] });
  root.append(
    h('div', {
      className: 'panel-section-head',
      children: [h('h2', { text: 'Cola de revisión', attrs: { id: 'mod-queue-title' } })],
    }),
    layout,
  );

  function renderEmptyDetail(): void {
    clear(detailNode);
    detailNode.append(
      h('p', {
        className: 'panel-empty',
        text: 'Selecciona un aporte de la lista para revisarlo.',
      }),
    );
    backButton.hidden = true;
  }

  function renderList(): void {
    clear(listNode);
    loadMoreButton.hidden = nextCursor === null;
    if (listLoading && items.length === 0) {
      setStatus(listStatus, 'Cargando aportes…');
      return;
    }
    if (listError !== '') {
      setStatus(listStatus, listError, 'error');
      return;
    }
    if (items.length === 0) {
      setStatus(listStatus, '');
      listNode.append(
        h('li', {
          className: 'queue-empty',
          text:
            filter === 'pending'
              ? 'No hay aportes pendientes.'
              : 'No hay aportes con este filtro.',
        }),
      );
      return;
    }
    setStatus(listStatus, '');
    for (const item of items) {
      const selected = item.id === selectedId;
      const button = h('button', {
        className: 'queue-row',
        attrs: {
          type: 'button',
          'data-id': item.id,
          'aria-current': selected ? 'true' : 'false',
        },
        children: [
          h('span', { className: 'queue-row__species' }, [
            h('em', { text: item.species }),
            h('span', {
              className: 'queue-row__common',
              text: item.common_name || 'Sin nombre común',
            }),
          ]),
          h('span', {
            className: 'queue-row__meta',
            text: `${barrioValue(item.barrio)}, ${formatDateTime(item.created_at)}`,
          }),
          h('span', {
            className: `badge badge--${item.status}`,
            text: statusLabel(item.status),
          }),
        ],
      });
      button.addEventListener('click', () => {
        void selectItem(item.id);
      });
      listNode.append(h('li', { children: [button] }));
    }
  }

  function updateHashForSelection(id: string | null): void {
    if (!syncHash) return;
    const base = `${window.location.pathname}${window.location.search}`;
    if (id) window.history.replaceState(null, '', `${base}#aporte=${encodeURIComponent(id)}`);
    else if (window.location.hash.startsWith('#aporte=')) window.history.replaceState(null, '', base);
  }

  async function loadQueue(append = false): Promise<void> {
    const sequence = ++listSequence;
    listLoading = true;
    listError = '';
    if (!append) {
      items = [];
      nextCursor = null;
    }
    renderList();
    const params = new URLSearchParams();
    if (filter !== 'all') params.set('status', filter);
    params.set('limit', '50');
    if (append && nextCursor) params.set('cursor', nextCursor);
    try {
      const data = await apiFetch<QueueResponse>(`/api/v1/admin/submissions?${params.toString()}`);
      if (sequence !== listSequence) return;
      items = append ? [...items, ...data.items] : data.items;
      nextCursor = data.next_cursor ?? null;
    } catch (error) {
      if (sequence !== listSequence) return;
      listError = error instanceof PanelApiError ? error.message : 'No se pudieron cargar los aportes.';
    } finally {
      if (sequence === listSequence) {
        listLoading = false;
        renderList();
      }
    }
  }

  async function loadNearby(lat: number, lon: number): Promise<{ trees: NearbyTree[]; failed: boolean }> {
    const cell = cellFor(lat, lon);
    if (!cell) return { trees: [], failed: false };
    let failed = false;
    const results = await Promise.all(
      neighborCells(cell).map(async (candidate) => {
        try {
          const response = await fetch(`/api/v1/tiles/${candidate}.json`, { cache: 'force-cache' });
          if (response.status === 404) return { ok: true, trees: [] as unknown[] };
          if (!response.ok) throw new Error('tile');
          const data = (await response.json()) as { trees?: unknown };
          return { ok: true, trees: Array.isArray(data.trees) ? data.trees : [] };
        } catch {
          failed = true;
          return { ok: false, trees: [] as unknown[] };
        }
      }),
    );
    const all = results.flatMap((result) => result.trees);
    return { trees: findNearbyTrees(all, lat, lon, DUPLICATE_WARNING_METERS), failed };
  }

  function renderReadOnlyDetail(
    item: Record<string, unknown>,
    nearby: { trees: NearbyTree[]; failed: boolean },
    events: { items: EventItem[]; error: string },
  ): void {
    const payload =
      item.payload && typeof item.payload === 'object'
        ? (item.payload as Record<string, unknown>)
        : {};
    clear(detailNode);
    const species = stringValue(item.species, 'Sin identificar');
    const common = stringValue(payload.cn, 'Sin nombre común');
    const status = stringValue(item.status, '');
    detailNode.append(
      h('header', {
        className: 'detail-head',
        children: [
          h('div', {}, [
            h('h3', { className: 'detail-title' }, [h('em', { text: species })]),
            h('p', { className: 'detail-common', text: common }),
          ]),
          h('span', { className: `badge badge--${status}`, text: statusLabel(status) }),
        ],
      }),
      h('p', { className: 'detail-id', text: `ID ${stringValue(item.id)}` }),
    );

    const fields = h('dl', { className: 'panel-dl' });
    detailRow(fields, 'Estado', statusLabel(status));
    detailRow(fields, 'Creado', formatDateTime(item.created_at));
    optionalDetailRow(fields, 'Actualizado', formatDateTime(item.updated_at));
    detailRow(fields, 'Especie', h('em', { text: species }));
    optionalDetailRow(
      fields,
      'Nombre común',
      typeof payload.cn === 'string' && payload.cn !== 'Sin identificar' && payload.cn !== 'Sin nombre común'
        ? payload.cn
        : '',
    );
    optionalDetailRow(fields, 'Familia', stringValue(payload.family, ''));
    optionalDetailRow(
      fields,
      'Forma de vida',
      FORM_LABELS[String(payload.form ?? '')] ?? stringValue(payload.form, ''),
    );
    optionalDetailRow(
      fields,
      'Origen',
      ORIGIN_LABELS[String(payload.origin ?? '')] ?? stringValue(payload.origin, ''),
    );
    detailRow(fields, 'Coordenadas', `${formatCoord(item.lat)}, ${formatCoord(item.lon)}`);
    optionalNumberRow(fields, 'Altura', payload.h, 'm');
    optionalNumberRow(fields, 'DAP', payload.dbh, 'cm');
    optionalNumberRow(fields, 'Fustes', payload.trunk, '');
    optionalDetailRow(
      fields,
      'Estado del árbol',
      ESTADO_LABELS[String(payload.estado ?? '')] ?? stringValue(payload.estado, ''),
    );
    optionalDetailRow(
      fields,
      'Riesgo',
      RIESGO_LABELS[String(payload.riesgo ?? '')] ?? stringValue(payload.riesgo, ''),
    );
    optionalDetailRow(
      fields,
      'Emplazamiento',
      hasText(payload.empl) ? stripEmplCode(payload.empl) : '',
    );
    detailRow(fields, 'Barrio', barrioValue(payload.barrio));
    optionalDetailRow(fields, 'Fecha de observación', stringValue(payload.observed_at, ''));
    optionalDetailRow(
      fields,
      'Método de observación',
      OBSERVATION_LABELS[String(payload.observation_source ?? '')] ??
        stringValue(payload.observation_source, ''),
    );
    optionalDetailRow(fields, 'Notas', stringValue(item.notes, ''));
    optionalDetailRow(fields, 'Licencia', stringValue(item.license_id, ''));
    if (hasText(item.reviewer)) detailRow(fields, 'Revisor', actorLabel(item.reviewer));
    if (hasText(item.review_reason)) detailRow(fields, 'Motivo de revisión', reasonLabel(item.review_reason));
    if (hasText(item.review_note)) detailRow(fields, 'Nota de revisión', item.review_note);
    if (hasText(item.duplicate_of)) detailRow(fields, 'Duplicado de', item.duplicate_of);
    if (hasText(item.compacted_at)) detailRow(fields, 'Compactado', formatDateTime(item.compacted_at));
    detailNode.append(fields);

    const contactRecord =
      item.contact && typeof item.contact === 'object' && !Array.isArray(item.contact)
        ? (item.contact as Record<string, unknown>)
        : null;
    const contactName = contactRecord && hasText(contactRecord.name) ? contactRecord.name : '';
    const contactEmail = contactRecord && hasText(contactRecord.email) ? contactRecord.email : '';
    if (contactName || contactEmail) {
      const contactList = h('dl', { className: 'panel-dl' });
      if (contactName) detailRow(contactList, 'Nombre', contactName);
      if (contactEmail) detailRow(contactList, 'Correo', contactEmail);
      detailNode.append(
        h('section', { className: 'detail-section' }, [
          h('h4', { text: 'Contacto' }),
          contactList,
        ]),
      );
    }

    const nearbySection = h('section', { className: 'detail-section' }, [
      h('h4', { text: `Árboles cercanos (${DUPLICATE_WARNING_METERS} m o menos)` }),
    ]);
    if (nearby.failed) {
      nearbySection.append(
        h('p', {
          className: 'notice notice--warn',
          text: 'No se pudo verificar si hay árboles cercanos.',
        }),
      );
    }
    if (nearby.trees.length > 0) {
      const list = h('ul', { className: 'nearby-list' });
      for (const tree of nearby.trees) {
        list.append(
          h('li', {}, [
            h('strong', { text: tree.id }),
            h('span', { text: ' ' }),
            h('em', { text: tree.sp || 'Sin identificar' }),
            h('span', { text: `, ${tree.cn || 'Sin nombre común'}, ${formatMeters(tree.distanceMeters)}` }),
          ]),
        );
      }
      nearbySection.append(list);
    } else if (!nearby.failed) {
      nearbySection.append(
        h('p', {
          className: 'panel-note',
          text: `Sin árboles cercanos a ${DUPLICATE_WARNING_METERS} m o menos.`,
        }),
      );
    }
    detailNode.append(nearbySection);

    const eventsSection = h('section', { className: 'detail-section' }, [h('h4', { text: 'Historial' })]);
    if (events.error !== '') {
      eventsSection.append(h('p', { className: 'panel-error', text: events.error }));
    } else if (events.items.length === 0) {
      eventsSection.append(h('p', { className: 'panel-note', text: 'Sin eventos.' }));
    } else {
      const list = h('ol', { className: 'event-list' });
      for (const event of events.items) {
        list.append(
          h('li', {}, [
            h('strong', { text: eventLabel(event.event) }),
            h('span', { text: `, ${actorLabel(event.actor)}, ${formatDateTime(event.at)}` }),
          ]),
        );
      }
      eventsSection.append(list);
    }
    detailNode.append(eventsSection);

    if (status !== 'pending') {
      detailNode.append(
        h('p', { className: 'panel-note', text: 'Este aporte ya no está pendiente; solo lectura.' }),
      );
      return;
    }
    if (!canWrite) {
      detailNode.append(
        h('p', { className: 'panel-note', text: 'Tu cuenta no puede modificar aportes.' }),
      );
      return;
    }

    const actionStatus = h('p', {
      className: 'panel-status',
      attrs: { role: 'status', 'aria-live': 'polite', id: 'mod-action-status' },
    });
    const noteInput = h('textarea', {
      attrs: {
        id: 'mod-note',
        rows: '3',
        maxlength: '1000',
        'aria-describedby': 'mod-note-hint',
      },
    });
    const noteCount = h('span', { className: 'counter', text: '0/1000' });
    noteInput.addEventListener('input', () => {
      noteCount.textContent = `${Array.from(noteInput.value).length}/1000`;
    });

    const approveButton = h('button', {
      className: 'btn btn--primary',
      text: 'Aprobar',
      attrs: { type: 'button', id: 'mod-approve' },
    });
    const rejectReason = h('select', {
      attrs: { id: 'mod-reject-reason' },
      children: Object.entries(REASON_LABELS).map(([value, label]) =>
        h('option', { text: label, attrs: { value } }),
      ),
    });
    const rejectButton = h('button', {
      className: 'btn btn--ghost',
      text: 'Rechazar',
      attrs: { type: 'button', id: 'mod-reject' },
    });
    const duplicateInput = h('input', {
      attrs: {
        id: 'mod-duplicate-of',
        type: 'text',
        placeholder: 'BAQ-0002-1-1',
        autocomplete: 'off',
        spellcheck: 'false',
        'aria-describedby': 'mod-duplicate-hint',
      },
    });
    const duplicateButton = h('button', {
      className: 'btn btn--ghost',
      text: 'Marcar duplicado',
      attrs: { type: 'button', id: 'mod-duplicate' },
    });

    const setBusy = (value: boolean): void => {
      busy = value;
      approveButton.disabled = value;
      rejectButton.disabled = value;
      duplicateButton.disabled = value;
    };

    const refreshAfterAction = async (id: string): Promise<void> => {
      await Promise.all([loadQueue(), loadDetail(id, true)]);
    };

    const runAction = async (
      action: 'approve' | 'reject' | 'duplicate',
      successMessage: string,
    ): Promise<void> => {
      if (busy) return;
      setStatus(actionStatus, '');
      const note = noteInput.value.trim();
      if (Array.from(note).length > 1000) {
        setStatus(actionStatus, 'La nota no puede superar 1000 caracteres.', 'error');
        noteInput.focus();
        return;
      }
      const body: Record<string, unknown> = {};
      if (note !== '') body.note = note;
      if (action === 'reject') body.reason = rejectReason.value;
      if (action === 'duplicate') {
        const duplicateOf = duplicateInput.value.trim();
        if (!DUPLICATE_ID_RE.test(duplicateOf)) {
          setStatus(
            actionStatus,
            'Escribe un ID válido: AP-AAAAMMDD-NNNNNN, BAQ-* o BV-*.',
            'error',
          );
          duplicateInput.focus();
          return;
        }
        body.duplicate_of = duplicateOf;
      }
      setBusy(true);
      setStatus(actionStatus, 'Guardando…');
      try {
        await apiFetch(`/api/v1/admin/submissions/${encodeURIComponent(String(item.id))}/${action}`, {
          method: 'POST',
          body,
        });
        setStatus(actionStatus, successMessage, 'ok');
        await refreshAfterAction(String(item.id));
      } catch (error) {
        const message = error instanceof PanelApiError ? error.message : 'No se pudo completar la acción.';
        setStatus(actionStatus, message, 'error');
        if (error instanceof PanelApiError && error.status === 409) {
          await refreshAfterAction(String(item.id));
        }
      } finally {
        setBusy(false);
      }
    };

    approveButton.addEventListener('click', () => {
      void runAction('approve', 'Aporte aprobado.');
    });
    rejectButton.addEventListener('click', () => {
      void runAction('reject', 'Aporte rechazado.');
    });
    duplicateButton.addEventListener('click', () => {
      void runAction('duplicate', 'Aporte marcado como duplicado.');
    });

    detailNode.append(
      h('section', { className: 'detail-section mod-actions' }, [
        h('h4', { text: 'Moderación' }),
        h('div', { className: 'field' }, [
          h('label', { text: 'Nota de revisión (opcional)', attrs: { for: 'mod-note' } }),
          noteInput,
          h('p', { className: 'field-hint', attrs: { id: 'mod-note-hint' } }, [
            'Máximo 1000 caracteres. ',
            noteCount,
          ]),
        ]),
        h('div', { className: 'action-row' }, [approveButton]),
        h('div', { className: 'action-row action-row--split' }, [
          h('div', { className: 'field' }, [
            h('label', { text: 'Motivo de rechazo', attrs: { for: 'mod-reject-reason' } }),
            rejectReason,
          ]),
          rejectButton,
        ]),
        h('div', { className: 'action-row action-row--split' }, [
          h('div', { className: 'field' }, [
            h('label', { text: 'ID del árbol existente', attrs: { for: 'mod-duplicate-of' } }),
            duplicateInput,
            h('p', {
              className: 'field-hint',
              text: 'Ejemplo: BAQ-0002-1-1, BV-2-30668 o AP-20261227-000042.',
              attrs: { id: 'mod-duplicate-hint' },
            }),
          ]),
          duplicateButton,
        ]),
        actionStatus,
      ]),
    );
  }

  async function loadDetail(id: string, keepList = false): Promise<void> {
    const sequence = ++detailSequence;
    backButton.hidden = false;
    clear(detailNode);
    detailNode.append(h('p', { className: 'panel-empty', text: 'Cargando aporte…' }));
    const contactQuery = canContact ? '?include_contact=true' : '';
    try {
      const item = await apiFetch<Record<string, unknown>>(
        `/api/v1/admin/submissions/${encodeURIComponent(id)}${contactQuery}`,
      );
      if (sequence !== detailSequence) return;
      const lat = typeof item.lat === 'number' ? item.lat : Number(item.lat);
      const lon = typeof item.lon === 'number' ? item.lon : Number(item.lon);
      const eventsPromise = apiFetch<{ events?: EventItem[] }>(
        `/api/v1/admin/events/${encodeURIComponent(id)}`,
      ).then(
        (data) => ({ items: Array.isArray(data.events) ? data.events : [], error: '' }),
        (error: unknown) => ({
          items: [] as EventItem[],
          error: error instanceof PanelApiError ? error.message : 'No se pudo cargar el historial.',
        }),
      );
      const nearbyPromise = loadNearby(lat, lon).catch(() => ({ trees: [], failed: true }));
      const [nearby, events] = await Promise.all([nearbyPromise, eventsPromise]);
      if (sequence !== detailSequence) return;
      renderReadOnlyDetail(item, nearby, events);
      if (!keepList) detailNode.focus();
    } catch (error) {
      if (sequence !== detailSequence) return;
      clear(detailNode);
      detailNode.append(
        h('p', {
          className: 'panel-error',
          text: error instanceof PanelApiError ? error.message : 'No se pudo cargar el aporte.',
        }),
      );
    }
  }

  async function selectItem(id: string): Promise<void> {
    selectedId = id;
    updateHashForSelection(id);
    renderList();
    await loadDetail(id);
  }

  function clearSelection(): void {
    selectedId = null;
    updateHashForSelection(null);
    detailSequence += 1;
    renderList();
    renderEmptyDetail();
  }

  filterSelect.addEventListener('change', () => {
    filter = filterSelect.value;
    void loadQueue();
  });
  refreshButton.addEventListener('click', () => {
    void loadQueue();
  });
  loadMoreButton.addEventListener('click', () => {
    void loadQueue(true);
  });
  backButton.addEventListener('click', clearSelection);

  renderList();
  renderEmptyDetail();
  void loadQueue().then(() => {
    if (selectedId) void loadDetail(selectedId);
  });

  return {
    refresh: () => loadQueue(),
  };
}
