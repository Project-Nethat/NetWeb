/**
 * Multi-Window Interactive Packet Injection Workbench:
 *   - Synthesizes raw packets directly from .bedins schemas & `builder { ... }` blocks
 *   - Renders smart beginner-friendly controls automatically:
 *       * `flags` -> interactive checkbox grid with layman descriptions
 *       * `enum`  -> dropdown menu with descriptions
 *       * `tlv`   -> human-friendly text/number inputs (no hex needed!)
 *       * `default` values pre-populated so every packet builds cleanly on first click
 *   - Supports dynamic `{var}` arrays cycling simultaneously on each send
 */
import { clear, el } from '../core/dom.js';
import { formatTimeUs } from '../core/format.js';
import { icon } from '../core/icons.js';
import { openSchemaPicker } from './inject_picker.js';
import { getHierarchyDoc } from '../config/protocol_hierarchy.js';
import { extractActionBuilderFromPacket, extractBuilderFromPacket, identifyBedcodeIdFromPacket, recalcRadiotapFields } from '../core/packet_to_builder.js';
import { validateInjectionConfig } from '../core/packet_validator.js';
import { getExpectedReplyInfo } from '../core/inject_replies.js';
import { collectTranslatablePacketItems } from '../core/translate_data.js';
import { createMacInput } from '../core/mac_picker.js';
import { openTranslateModal } from './translate_modal.js';

export function createInjectView({ store, drivers, contextMenu, commands = null }) {
  const tabStrip = el('div', { class: 'term-tabs' });
  const bodyWrap = el('div', { class: 'split-v', style: 'flex:1 1 auto;' });
  const ifaceSel = el('select', { class: 'select', style: 'min-width:120px;' });
  const schemaBtn = el('button', {
    type: 'button',
    class: 'btn',
    style: 'min-width:205px;justify-content:space-between;',
    html: `${icon('layers')}<span>Choose protocol…</span>${icon('chevD')}`,
    onClick: () => openSchemaPicker({
      schemas,
      selectedId: ensureLocalJob()?.bedcode_id || 5010,
      onSelect: (sc) => {
        const job = ensureLocalJob();
        if (job) {
          job.bedcode_id = sc.bedcode_id;
          job.fields = []; /* reset to fresh defaults for newly chosen protocol */
        }
        schemaSel.value = String(sc.bedcode_id);
        loadSchemaFor(sc.bedcode_id, true);
      },
    }),
  });
  const schemaSel = el('select', { class: 'select hidden' });
  const infoStrip = el('div', { class: 'schema-info-strip hidden' });
  const guardrailStrip = el('div', { class: 'guardrail-strip hidden' });
  const modeSel = el('select', { class: 'select' }, [
    el('option', { value: 'schema', text: '.bedins Builder' }),
    el('option', { value: 'raw', text: 'Raw Hex' }),
  ]);
  const intervalInp = el('input', { class: 'input mono', type: 'number', min: '10', value: '1000', style: 'width:80px;' });
  const countInp = el('input', { class: 'input mono', type: 'number', min: '0', value: '0', style: 'width:70px;' });
  const rawHexInp = el('textarea', { class: 'textarea hidden', style: 'min-height:84px;', placeholder: 'Raw hex bytes (supports {var} placeholders)…' });
  const fieldsContainer = el('div', { class: 'pane-scroll', style: 'padding:8px 10px;' });
  const varsBody = el('tbody');
  const previewEl = el('pre', { class: 'console-out selectable', text: 'Click "Build Hex" or "Send Once" to synthesize packet bytes.' });
  const statsLabel = el('span', { class: 'mono muted', text: '0 sent · 0 err' });
  const endianChip = el('span', { class: 'chip info', text: 'big-endian' });

  /** @type {Map<number, any>} */
  const jobs = new Map();
  let schemas = [];
  let activeId = null;
  let activeSchema = null;
  let pollTimer = null;

  function ensureLocalJob() {
    return (activeId && jobs.has(activeId)) ? jobs.get(activeId) : null;
  }

  function collectFieldsFromJob(job) {
    const fields = (job.fields || []).filter((f) => f.key).map((f) => ({ key: f.key, value: f.value }));
    if (activeSchema && activeSchema.bedcode_id === Number(job.bedcode_id)) {
      recalcRadiotapFields(activeSchema, fields);
    }
    return fields;
  }

  function setFieldValue(job, key, value) {
    job.fields = job.fields || [];
    const hit = job.fields.find((f) => f.key === key);
    if (hit) hit.value = value;
    else job.fields.push({ key, value });
    renderGuardrails(); renderReplies();
  }

  function renderGuardrails() {
    clear(guardrailStrip);
    const job = ensureLocalJob();
    if (!job) {
      guardrailStrip.classList.add('hidden');
      return;
    }
    const st = store.getState();
    const diags = validateInjectionConfig({
      schema: activeSchema,
      fields: collectFieldsFromJob(job),
      job: {
        ...job,
        iface: ifaceSel.value || job.iface,
        use_raw_hex: modeSel.value === 'raw',
        raw_hex: rawHexInp.value,
        interval_ms: parseInt(intervalInp.value || String(job.interval_ms || 1000), 10),
        count: parseInt(countInp.value || String(job.count || 0), 10),
      },
      interfaces: st.interfaces || [],
      packets: st.packets || [],
    });
    if (diags.length === 0) {
      guardrailStrip.classList.add('hidden');
      return;
    }
    for (const d of diags) {
      const chipCls = d.severity === 'err' ? 'err' : (d.severity === 'warn' ? 'warn' : 'info');
      const chipTxt = d.severity === 'err' ? 'ERROR' : (d.severity === 'warn' ? 'WARN' : 'INFO');
      const fixBtn = d.fix ? el('button', {
        type: 'button',
        class: 'btn',
        style: 'padding:1px 7px;font-size:10.5px;margin-left:auto;',
        text: d.fix.label,
        onClick: () => {
          if (d.fix.patch?.interval_ms !== undefined) {
            job.interval_ms = d.fix.patch.interval_ms;
            intervalInp.value = String(d.fix.patch.interval_ms);
          }
          if (d.fix.patch?.fields) {
            for (const [k, v] of Object.entries(d.fix.patch.fields)) {
              setFieldValue(job, k, v);
            }
            renderFieldsPanel();
          }
          renderGuardrails(); renderReplies();
        },
      }) : null;
      guardrailStrip.appendChild(el('div', { class: 'guardrail-row' }, [
        el('span', { class: `chip ${chipCls}`, text: chipTxt }),
        el('span', { text: d.message }),
        fixBtn,
      ]));
    }
    guardrailStrip.classList.remove('hidden');
  }

  function getFieldValue(job, key, fallback = '') {
    const hit = (job.fields || []).find((f) => f.key === key);
    return hit !== undefined ? hit.value : fallback;
  }

  function seedDefaults(job, schema) {
    if (!job || !schema) return;
    for (const f of schema.fields || []) {
      if (f.default !== undefined && f.default !== '') {
        const exists = (job.fields || []).some((x) => x.key === f.name);
        if (!exists) setFieldValue(job, f.name, f.default);
      }
    }
  }

  function renderTabs() {
    clear(tabStrip);
    for (const [id, job] of jobs.entries()) {
      const dot = el('span', { class: `status-dot ${job.running ? 'ok' : ''}` });
      const closeBtn = el('button', {
        type: 'button',
        class: 'term-tab-close',
        html: icon('x'),
        title: 'Delete injection window',
        onClick: async (e) => { e.stopPropagation(); await deleteWindow(id); },
      });
      const tab = el('div', {
        class: `term-tab${id === activeId ? ' active' : ''}`,
        onClick: () => selectWindow(id),
      }, [dot, el('span', { class: 'mono', text: job.name || `inject-${id}` }), closeBtn]);
      contextMenu.bindContextMenu(tab, () => [
        {
          label: 'Rename Window',
          icon: 'code',
          action: () => {
            const next = window.prompt('Rename injection window:', job.name || `inject-${id}`);
            if (next && next.trim()) { job.name = next.trim(); renderTabs(); persistJob(job); }
          },
        },
        { label: 'Stop Schedule', icon: 'stop', disabled: !job.running, action: () => drivers.inject.stopJob(id).then(() => syncJobs()) },
        { type: 'separator' },
        { label: 'Delete Window', icon: 'x', action: () => deleteWindow(id) },
      ]);
      tabStrip.appendChild(tab);
    }

    tabStrip.appendChild(el('button', {
      type: 'button',
      class: 'btn term-tab-add',
      html: `${icon('plus')}<span>Window</span>`,
      onClick: createWindow,
    }));
  }

  function renderFlagsWidget(job, f) {
    const rawStr = getFieldValue(job, f.name, f.default || '0');
    const isTemplate = rawStr.includes('{');
    let numeric = 0;
    if (!isTemplate) {
      const parsed = parseInt(rawStr, rawStr.startsWith('0x') || rawStr.startsWith('0X') ? 16 : 10);
      numeric = Number.isNaN(parsed) ? 0 : parsed;
    }

    const valInp = el('input', {
      class: 'input mono',
      value: rawStr,
      style: 'width:120px;',
      placeholder: '0x0411 or {var}',
    });
    const boxes = [];

    const syncInput = () => {
      let mask = 0;
      for (const b of boxes) if (b.chk.checked) mask |= b.bit;
      const hex = `0x${mask.toString(16).padStart(4, '0')}`;
      valInp.value = hex;
      setFieldValue(job, f.name, hex);
    };

    const grid = el('div', { class: 'flags-grid' });
    for (const fl of f.flags) {
      const bit = Number(fl.key);
      const chk = el('input', { type: 'checkbox', checked: !isTemplate && ((numeric & bit) !== 0) });
      chk.addEventListener('change', syncInput);
      boxes.push({ bit, chk });
      grid.appendChild(el('label', { class: 'flag-card' }, [
        el('div', { class: 'flag-card-top' }, [
          chk,
          el('strong', { text: fl.label }),
          el('span', { class: 'mono muted', style: 'font-size:10px;margin-left:auto;', text: `0x${bit.toString(16)}` }),
        ]),
        fl.desc ? el('div', { class: 'flag-card-desc', text: fl.desc }) : null,
      ]));
    }

    valInp.addEventListener('input', () => {
      setFieldValue(job, f.name, valInp.value);
      if (!valInp.value.includes('{')) {
        const p = parseInt(valInp.value, 0);
        if (!Number.isNaN(p)) {
          for (const b of boxes) b.chk.checked = (p & b.bit) !== 0;
        }
      }
    });

    return el('div', { style: 'display:flex;flex-direction:column;gap:6px;width:100%;' }, [
      el('div', { style: 'display:flex;align-items:center;gap:8px;' }, [
        el('span', { class: 'muted', style: 'font-size:10.5px;', text: 'Combined bitmask:' }),
        valInp,
      ]),
      grid,
    ]);
  }

  function renderEnumWidget(job, f) {
    const curVal = getFieldValue(job, f.name, f.default || '');
    const sel = el('select', { class: 'select', style: 'width:100%;' });
    for (const e of f.enums) {
      const optVal = f.fmt === 'hex' ? `0x${Number(e.key).toString(16).padStart(4, '0')}` : String(e.key);
      const opt = el('option', { value: optVal, text: `${optVal} — ${e.label}` });
      if (curVal === optVal || Number(curVal) === Number(e.key)) opt.selected = true;
      sel.appendChild(opt);
    }
    const customOpt = el('option', { value: '__custom__', text: 'Custom / {var}…' });
    sel.appendChild(customOpt);

    const descEl = el('div', { class: 'muted', style: 'font-size:10.5px;margin-top:2px;' });
    const customInp = el('input', {
      class: 'input mono hidden',
      value: curVal,
      placeholder: 'Custom value or {var}',
      style: 'width:100%;margin-top:4px;',
    });

    const syncDesc = () => {
      const matched = f.enums.find((e) => Number(e.key) === parseInt(sel.value, 0));
      descEl.textContent = matched?.desc || '';
    };

    if (curVal && curVal.includes('{')) {
      sel.value = '__custom__';
      customInp.classList.remove('hidden');
    }
    syncDesc();

    sel.addEventListener('change', () => {
      if (sel.value === '__custom__') {
        customInp.classList.remove('hidden');
        customInp.focus();
      } else {
        customInp.classList.add('hidden');
        setFieldValue(job, f.name, sel.value);
        syncDesc();
      }
    });
    customInp.addEventListener('input', () => setFieldValue(job, f.name, customInp.value));

    return el('div', { style: 'width:100%;' }, [sel, customInp, descEl]);
  }

  function renderFieldsPanel() {
    clear(fieldsContainer);
    const job = ensureLocalJob();
    if (!job || !activeSchema) {
      fieldsContainer.appendChild(el('div', { class: 'empty-state', text: 'Select a protocol schema above to configure its fields.' }));
      return;
    }

    endianChip.textContent = `${activeSchema.endian || 'big'}-endian`;
    schemaBtn.innerHTML = `${icon('layers')}<span>${activeSchema.bedcode_id} · ${activeSchema.name}</span>${icon('chevD')}`;

    clear(infoStrip);
    const cat = activeSchema.category || '';
    const catDoc = getHierarchyDoc(cat);
    infoStrip.appendChild(el('div', { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
      el('span', { class: 'chip', text: cat.replaceAll('/', ' › ') || 'Frame' }),
      activeSchema.has_builder ? el('span', { class: 'chip ok', text: 'Zero-Hex Builder' }) : null,
      el('strong', { text: activeSchema.short_desc || catDoc.short || activeSchema.name }),
    ]));
    if (activeSchema.long_desc) {
      infoStrip.appendChild(el('div', { class: 'muted', style: 'font-size:11px;margin-top:2px;', text: activeSchema.long_desc }));
    }
    infoStrip.classList.remove('hidden');

    const grouped = new Map();
    const list = activeSchema.fields || [];
    for (const f of list) {
      const sec = f.section || 'Packet Fields';
      if (!grouped.has(sec)) grouped.set(sec, []);
      grouped.get(sec).push(f);
    }

    for (const [secName, items] of grouped.entries()) {
      const secCard = el('div', { class: 'builder-section' }, [
        el('div', { class: 'builder-section-title', text: secName }),
      ]);

      for (const f of items) {
        let control;
        if (f.flags?.length) {
          control = renderFlagsWidget(job, f);
        } else if (f.enums?.length) {
          control = renderEnumWidget(job, f);
        } else if (f.type === 'mac') {
          const macCtrl = createMacInput({
            value: getFieldValue(job, f.name, f.default || ''),
            placeholder: 'ff:ff:ff:ff:ff:ff or {var}',
            store,
            contextMenu,
            commands,
            onChange: (v) => setFieldValue(job, f.name, v),
          });
          control = macCtrl.el;
        } else {
          const inp = el('input', {
            class: 'input mono',
            value: getFieldValue(job, f.name, f.default || ''),
            placeholder: f.type === 'ipv4' ? '10.0.0.1 or {var}'
              : f.is_tlv ? 'Leave blank to omit TLV, or enter value / {var}'
                : 'value or {var}',
            style: 'width:100%;',
          });
          inp.addEventListener('input', () => setFieldValue(job, f.name, inp.value));
          control = inp;
        }

        const isWide = !!(f.flags?.length);
        secCard.appendChild(el('div', { class: `builder-field-row${isWide ? ' wide' : ''}` }, [
          el('div', { class: 'builder-field-meta' }, [
            el('div', { style: 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, [
              el('strong', { text: f.label || f.name }),
              el('span', { class: 'chip', text: f.type }),
              f.is_tlv ? el('span', { class: 'chip info', text: `TLV ${f.tlv_tag}` }) : null,
            ]),
            f.hint ? el('div', { class: 'muted', style: 'font-size:10.5px;margin-top:2px;', text: f.hint }) : null,
          ]),
          el('div', { class: 'builder-field-ctrl' }, [control]),
        ]));
      }
      fieldsContainer.appendChild(secCard);
    }

    if (!activeSchema.has_builder) {
      const extraSec = el('div', { class: 'builder-section' }, [
        el('div', { class: 'builder-section-title', text: 'Optional Wrapping / Raw Layers' }),
      ]);
      for (const ex of [
        { name: '_prefix_hex', label: 'Outer Prefix (Hex)', hint: 'Optional outer layer bytes prepended before this frame.' },
        { name: '_payload_hex', label: 'Inner Payload (Hex)', hint: 'Optional encapsulated payload bytes appended after this frame.' },
      ]) {
        const inp = el('input', {
          class: 'input mono',
          value: getFieldValue(job, ex.name, ''),
          placeholder: 'Optional hex bytes or {var}',
          style: 'width:100%;',
        });
        inp.addEventListener('input', () => setFieldValue(job, ex.name, inp.value));
        extraSec.appendChild(el('div', { class: 'builder-field-row' }, [
          el('div', { class: 'builder-field-meta' }, [
            el('strong', { text: ex.label }),
            el('div', { class: 'muted', style: 'font-size:10.5px;', text: ex.hint }),
          ]),
          el('div', { class: 'builder-field-ctrl' }, [inp]),
        ]));
      }
      fieldsContainer.appendChild(extraSec);
    }
  }

  function renderVarsTable() {
    clear(varsBody);
    const job = ensureLocalJob();
    if (!job) return;
    job.vars = job.vars || [];
    if (job.vars.length === 0) {
      varsBody.appendChild(el('tr', {}, [
        el('td', { colspan: '3', class: 'muted', style: 'padding:10px;text-align:center;', text: 'No dynamic variables. Put {x} in any field value and click "+ Variable" to cycle values per send.' }),
      ]));
      return;
    }
    job.vars.forEach((v, idx) => {
      const nameInp = el('input', { class: 'input mono', value: v.name || '', placeholder: 'ssid', style: 'width:84px;' });
      const valsInp = el('input', { class: 'input mono', value: (v.values || []).join(', '), placeholder: 'Lab_1, Lab_2, Lab_3', style: 'width:100%;' });
      nameInp.addEventListener('input', () => { v.name = nameInp.value.trim(); });
      valsInp.addEventListener('input', () => { v.values = valsInp.value.split(',').map((s) => s.trim()).filter(Boolean); });
      varsBody.appendChild(el('tr', {}, [
        el('td', {}, [nameInp]),
        el('td', { style: 'width:100%;' }, [valsInp]),
        el('td', {}, [el('button', {
          type: 'button',
          class: 'btn btn-ghost btn-icon',
          html: icon('x'),
          onClick: () => { job.vars.splice(idx, 1); renderVarsTable(); },
        })]),
      ]));
    });
  }

  function syncFormFromJob(job) {
    if (!job) return;
    if (job.iface) ifaceSel.value = job.iface;
    modeSel.value = job.use_raw_hex ? 'raw' : 'schema';
    rawHexInp.value = job.raw_hex || '';
    rawHexInp.classList.toggle('hidden', !job.use_raw_hex);
    intervalInp.value = String(job.interval_ms || 1000);
    countInp.value = String(job.count || 0);
    statsLabel.textContent = `${job.sent || 0} sent · ${job.errors || 0} err${job.last_error ? ` (${job.last_error})` : ''}`;
    if (job.last_hex) {
      previewEl.textContent = `Last emitted (${job.last_len || Math.floor(job.last_hex.length / 2)} bytes):\n${job.last_hex}`;
    }
    if (job.bedcode_id) schemaSel.value = String(job.bedcode_id);
  }

  function applyFormToJob(job) {
    job.iface = ifaceSel.value;
    job.bedcode_id = parseInt(schemaSel.value || String(job.bedcode_id || 5010), 10);
    job.use_raw_hex = modeSel.value === 'raw';
    job.raw_hex = rawHexInp.value.trim();
    job.interval_ms = Math.max(10, parseInt(intervalInp.value || '1000', 10));
    job.count = Math.max(0, parseInt(countInp.value || '0', 10));
  }

  async function loadSchemaFor(bid, applyDefaults = false) {
    if (!bid) return;
    try {
      activeSchema = await drivers.inject.getSchema(bid);
      const job = ensureLocalJob();
      if (job && (applyDefaults || !job.fields || job.fields.length === 0)) {
        seedDefaults(job, activeSchema);
      }
      renderFieldsPanel();
      renderGuardrails(); renderReplies();
    } catch (err) {
      store.setState({ alert: { kind: 'err', text: err.message } });
    }
  }

  async function selectWindow(id) {
    if (!jobs.has(id)) return;
    activeId = id;
    const job = jobs.get(id);
    syncFormFromJob(job);
    renderTabs();
    renderVarsTable();
    await loadSchemaFor(job.bedcode_id || 5010, false);
  }

  async function persistJob(job) {
    applyFormToJob(job);
    const res = await drivers.inject.saveJob({
      id: job.id,
      name: job.name,
      iface: job.iface,
      bedcode_id: job.bedcode_id,
      use_raw_hex: job.use_raw_hex ? 1 : 0,
      raw_hex: job.raw_hex,
      interval_ms: job.interval_ms,
      count: job.count,
      fields: collectFieldsFromJob(job),
      vars: (job.vars || []).filter((v) => v.name && v.values?.length),
    });
    if (Array.isArray(res.jobs)) {
      for (const j of res.jobs) {
        if (jobs.has(j.id)) Object.assign(jobs.get(j.id), j);
        else jobs.set(j.id, j);
      }
    }
    return res;
  }

  async function createWindow() {
    try {
      const firstIface = store.getState().interfaces?.[0]?.name || '';
      const defaultBid = schemas.some((s) => s.bedcode_id === 5010) ? 5010 : (schemas[0]?.bedcode_id || 1010);
      const res = await drivers.inject.saveJob({
        name: `inject-${jobs.size + 1}`,
        iface: firstIface,
        bedcode_id: defaultBid,
        interval_ms: defaultBid === 5010 ? 100 : 1000,
        count: 0,
        fields: [],
        vars: [],
      });
      if (Array.isArray(res.jobs)) {
        jobs.clear();
        for (const j of res.jobs) jobs.set(j.id, j);
      }
      if (res.id) await selectWindow(res.id);
    } catch (err) {
      store.setState({ alert: { kind: 'err', text: err.message } });
    }
  }

  async function deleteWindow(id) {
    await drivers.inject.deleteJob(id).catch(() => {});
    jobs.delete(id);
    if (activeId === id) {
      activeId = jobs.keys().next().value || null;
      if (activeId) await selectWindow(activeId);
      else { renderTabs(); renderFieldsPanel(); renderVarsTable(); }
    } else renderTabs();
  }

  async function syncJobs() {
    try {
      const res = await drivers.inject.listJobs();
      const list = Array.isArray(res.jobs) ? res.jobs : [];
      for (const j of list) {
        if (jobs.has(j.id)) {
          const cur = jobs.get(j.id);
          cur.running = j.running; cur.sent = j.sent; cur.errors = j.errors;
          cur.last_error = j.last_error; cur.last_hex = j.last_hex; cur.last_len = j.last_len;
        } else jobs.set(j.id, j);
      }
      if (activeId && jobs.has(activeId)) {
        const j = jobs.get(activeId);
        statsLabel.textContent = `${j.sent || 0} sent · ${j.errors || 0} err${j.last_error ? ` (${j.last_error})` : ''}`;
        if (j.last_hex) {
          previewEl.textContent = `Last emitted (${j.last_len || Math.floor(j.last_hex.length / 2)} bytes):\n${j.last_hex}`;
        }
      }
      renderTabs();
    } catch { /* ignore */ }
  }

  modeSel.addEventListener('change', () => {
    rawHexInp.classList.toggle('hidden', modeSel.value !== 'raw');
    renderGuardrails(); renderReplies();
  });
  ifaceSel.addEventListener('change', renderGuardrails);
  intervalInp.addEventListener('input', renderGuardrails);
  countInp.addEventListener('input', renderGuardrails);
  rawHexInp.addEventListener('input', renderGuardrails);

  const buildBtn = el('button', {
    type: 'button',
    class: 'btn',
    text: 'Build Hex',
    onClick: async () => {
      const job = ensureLocalJob();
      if (!job) return;
      applyFormToJob(job);
      try {
        const res = await drivers.inject.build(job.bedcode_id, collectFieldsFromJob(job));
        previewEl.textContent = `Built (${res.length} bytes, ${activeSchema?.endian || 'big'}-endian):\n${res.hex}`;
      } catch (err) {
        previewEl.textContent = `Build error: ${err.message}`;
      }
    },
  });

  const sendOnceBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary',
    text: 'Send Once',
    onClick: async () => {
      const job = ensureLocalJob();
      if (!job) return;
      applyFormToJob(job);
      try {
        const res = await drivers.inject.sendOnce({
          iface: job.iface,
          bedcodeId: job.bedcode_id,
          fields: collectFieldsFromJob(job),
          hex: job.use_raw_hex ? job.raw_hex : '',
        });
        previewEl.textContent = `Sent (${res.length} bytes on ${job.iface}):\n${res.hex}`;
        store.setState({ alert: { kind: 'ok', text: `Injected ${res.length} bytes onto ${job.iface}.` } });
      } catch (err) {
        store.setState({ alert: { kind: 'err', text: err.message } });
      }
    },
  });

  const startBtn = el('button', {
    type: 'button',
    class: 'btn',
    html: `${icon('play')}<span>Start Schedule</span>`,
    onClick: async () => {
      const job = ensureLocalJob();
      if (!job) return;
      try {
        await persistJob(job);
        await drivers.inject.startJob(job.id);
        await syncJobs();
      } catch (err) {
        store.setState({ alert: { kind: 'err', text: err.message } });
      }
    },
  });

  const stopBtn = el('button', {
    type: 'button',
    class: 'btn btn-danger',
    html: `${icon('stop')}<span>Stop</span>`,
    onClick: async () => {
      const job = ensureLocalJob();
      if (!job) return;
      await drivers.inject.stopJob(job.id).catch(() => {});
      await syncJobs();
    },
  });

  const addVarBtn = el('button', {
    type: 'button',
    class: 'btn',
    html: `${icon('plus')}<span>Variable</span>`,
    onClick: () => {
      const job = ensureLocalJob();
      if (!job) return;
      job.vars = job.vars || [];
      job.vars.push({ name: `v${job.vars.length + 1}`, values: [] });
      renderVarsTable();
    },
  });

  const toolbar = el('div', { class: 'pane-toolbar' }, [
    el('label', { text: 'Interface' }), ifaceSel,
    el('label', { text: 'Mode' }), modeSel,
    el('label', { text: 'Protocol' }), schemaBtn, schemaSel,
    endianChip,
    el('label', { text: 'Interval(ms)' }), intervalInp,
    el('label', { text: 'Count(0=∞)' }), countInp,
    buildBtn, sendOnceBtn, startBtn, stopBtn,
    statsLabel,
  ]);

  bodyWrap.appendChild(toolbar);
  bodyWrap.appendChild(infoStrip);
  bodyWrap.appendChild(guardrailStrip);
  bodyWrap.appendChild(rawHexInp);
  bodyWrap.appendChild(el('div', { class: 'split-h', style: 'grid-template-columns:1.45fr 0.95fr;' }, [
    el('div', { class: 'pane border-right' }, [
      el('div', { class: 'pane-header', text: 'Interactive Packet Builder (Zero-Hex)' }),
      fieldsContainer,
    ]),
    el('div', { class: 'split-v' }, [
      el('div', { class: 'pane', style: 'flex:1 1 56%;' }, [
        el('div', { class: 'pane-header' }, [el('span', { text: 'Dynamic {var} Arrays' }), addVarBtn]),
        el('div', { class: 'pane-scroll' }, [
          el('table', { class: 'data-table' }, [
            el('thead', {}, [el('tr', {}, [
              el('th', { text: 'Var' }),
              el('th', { text: 'Comma-separated values (cycles per send)' }),
              el('th', { text: '' }),
            ])]),
            varsBody,
          ]),
        ]),
      ]),
      el('div', { class: 'pane border-top', style: 'flex:1 1 44%;' }, [
        el('div', { class: 'pane-header', text: 'Synthesized Raw Bytes (Hex)' }),
        el('div', { class: 'pane-scroll' }, [previewEl]),
      ]),
    ]),
  ]));

  const repliesTitle = el('span', { text: 'Replies' });
  const repliesHint = el('span', { class: 'muted', style: 'font-size:11px;' });
  const repliesCountChip = el('span', { class: 'chip info', text: '0' });
  const repliesBody = el('tbody');
  const repliesPane = el('div', { class: 'pane border-top hidden', style: 'min-height:170px;max-height:240px;' }, [
    el('div', { class: 'pane-header' }, [
      repliesTitle,
      repliesCountChip,
      repliesHint,
    ]),
    el('div', { class: 'pane-scroll' }, [
      el('table', { class: 'data-table' }, [
        el('thead', {}, [el('tr', {}, [
          el('th', { text: '#' }),
          el('th', { text: 'Time' }),
          el('th', { text: 'Source' }),
          el('th', { text: 'Destination' }),
          el('th', { text: 'Proto' }),
          el('th', { text: 'Len' }),
          el('th', { text: 'Summary' }),
        ])]),
        repliesBody,
      ]),
    ]),
  ]);

  function renderReplies() {
    const job = ensureLocalJob();
    const info = getExpectedReplyInfo(job);
    if (!info) {
      repliesPane.classList.add('hidden');
      return;
    }
    repliesPane.classList.remove('hidden');
    const s = store.getState();
    const pkts = Array.isArray(s.packets) ? s.packets : [];
    const matched = pkts.filter((p) => info.match(p)).slice(-50).reverse();
    const selId = s.selectedPacket?.id || 0;

    repliesTitle.textContent = `Replies — ${info.title}`;
    repliesCountChip.textContent = String(matched.length);
    repliesHint.textContent = s.capture?.running
      ? info.hint
      : `${info.hint} · (start Capture on ${job.iface || 'interface'} for live replies)`;

    clear(repliesBody);
    if (matched.length === 0) {
      repliesBody.appendChild(el('tr', {}, [
        el('td', { colspan: '7', class: 'muted', style: 'text-align:center;padding:14px;', text: 'No matching replies captured yet.' }),
      ]));
      return;
    }

    for (const p of matched) {
      const tr = el('tr', {
        class: p.id === selId ? 'selected' : '',
        onClick: () => store.setState({ selectedPacket: p }),
      }, [
        el('td', { class: 'mono', text: String(p.id) }),
        el('td', { class: 'mono muted', text: formatTimeUs(p.ts_us || p.timestamp_us) }),
        el('td', { text: p.src || '—' }),
        el('td', { text: p.dst || '—' }),
        el('td', {}, [el('span', { class: 'chip', text: p.protocol || 'UNK' })]),
        el('td', { class: 'mono', text: String(p.wire_len || p.cap_len || p.captured_len || 0) }),
        el('td', { class: 'selectable', text: p.summary || '' }),
      ]);
      if (contextMenu) {
        contextMenu.bindContextMenu(tr, () => {
          store.setState({ selectedPacket: p });
          const bid = identifyBedcodeIdFromPacket(p);
          const allSchemas = store.getState().schemas || schemas || [];
          const sc = allSchemas.find((x) => Number(x.bedcode_id) === Number(bid));
          const actions = Array.isArray(sc?.actions) ? sc.actions : [];
          const actionSub = actions.length > 0
            ? actions.map((act) => ({
              label: act.label,
              icon: 'send',
              action: () => commands?.run('packet.runAction', p, act),
            }))
            : [{ label: 'No paired actions for this frame', disabled: true }];

          return [
            { label: 'Follow Conversation', icon: 'activity', disabled: !p.src || !p.dst, action: () => commands?.run('packet.followConversation', p) },
            { label: 'Packet Specific Actions', icon: 'send', submenu: actionSub },
            {
              label: 'Translate Unencrypted Data',
              icon: 'code',
              action: () => openTranslateModal({
                title: `Packet #${p.id} — Unencrypted Data Translation`,
                items: collectTranslatablePacketItems(p),
              }),
            },
            { label: 'Edit and Send', icon: 'code', action: () => commands?.run('packet.editAndSend', p) },
            { type: 'separator' },
            { label: 'Copy Summary', icon: 'copy', action: () => navigator.clipboard?.writeText(p.summary || '') },
            { label: 'Copy Full JSON', icon: 'code', action: () => navigator.clipboard?.writeText(JSON.stringify(p, null, 2)) },
            { label: 'Open Alpine Terminal', icon: 'terminal', action: () => commands?.run('nav.terminal') },
          ];
        });
      }
      repliesBody.appendChild(tr);
    }
  }

  bodyWrap.appendChild(repliesPane);

  const root = el('div', { class: 'split-v' }, [tabStrip, bodyWrap]);

  let initPromise = null;
  async function initData() {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      try {
        const prevBid = (activeId && jobs.get(activeId)?.bedcode_id) || parseInt(schemaSel.value || '0', 10);
        const sres = await drivers.inject.listSchemas();
        schemas = Array.isArray(sres.schemas) ? sres.schemas : [];
        clear(schemaSel);
        for (const sc of schemas) {
          schemaSel.appendChild(el('option', { value: String(sc.bedcode_id), text: `${sc.bedcode_id} · ${sc.name}` }));
        }
        if (prevBid) schemaSel.value = String(prevBid);
      } catch { /* ignore */ }
      await syncJobs();
      if (jobs.size === 0) await createWindow();
      else if (!activeId) await selectWindow(jobs.keys().next().value);
      else if (jobs.get(activeId)?.bedcode_id) {
        schemaSel.value = String(jobs.get(activeId).bedcode_id);
        if (!activeSchema) await loadSchemaFor(jobs.get(activeId).bedcode_id, false);
      }
    })();
    try {
      await initPromise;
    } finally {
      initPromise = null;
    }
  }

  store.subscribe((s) => {
    if (s.interfaces?.length && ifaceSel.options.length !== s.interfaces.length) {
      const prev = ifaceSel.value;
      clear(ifaceSel);
      for (const it of s.interfaces) {
        ifaceSel.appendChild(el('option', { value: it.name, text: `${it.name}${it.up ? ' (up)' : ''}` }));
      }
      if (prev) ifaceSel.value = prev;
    }
    renderReplies();
  });

  async function openFromPacket(pkt) {
    if (!pkt) return;
    await initData();
    if (schemas.length === 0) {
      try {
        const sres = await drivers.inject.listSchemas();
        schemas = Array.isArray(sres.schemas) ? sres.schemas : [];
        clear(schemaSel);
        for (const sc of schemas) {
          schemaSel.appendChild(el('option', { value: String(sc.bedcode_id), text: `${sc.bedcode_id} · ${sc.name}` }));
        }
      } catch { /* ignore */ }
    }

    const bid = identifyBedcodeIdFromPacket(pkt);
    let schema = null;
    if (bid > 0) {
      schema = await drivers.inject.getSchema(bid).catch(() => null);
    }

    const extracted = extractBuilderFromPacket(pkt, schema);
    const capSrc = store.getState().capture?.source || '';
    const iface = store.getState().interfaces?.some((it) => it.name === capSrc)
      ? capSrc
      : (store.getState().interfaces?.[0]?.name || '');

    const winName = schema
      ? `edit-${schema.name.toLowerCase()}-${pkt.id || jobs.size + 1}`.slice(0, 40)
      : `edit-pkt-${pkt.id || jobs.size + 1}`;

    try {
      const res = await drivers.inject.saveJob({
        name: winName,
        iface,
        bedcode_id: extracted.bedcodeId || (schemas[0]?.bedcode_id || 5010),
        use_raw_hex: extracted.useRawHex ? 1 : 0,
        raw_hex: extracted.useRawHex ? extracted.rawHex : '',
        interval_ms: Number(extracted.bedcodeId) === 5010 ? 100 : 1000,
        count: 0,
        fields: extracted.fields,
        vars: [],
      });
      if (Array.isArray(res.jobs)) {
        jobs.clear();
        for (const j of res.jobs) jobs.set(j.id, j);
      }
      if (res.id) {
        activeId = res.id;
        const job = jobs.get(res.id);
        if (job) {
          job.fields = extracted.fields;
          job.use_raw_hex = extracted.useRawHex;
          job.raw_hex = extracted.rawHex;
          syncFormFromJob(job);
        }
        activeSchema = schema;
        renderTabs();
        renderVarsTable();
        if (schema) {
          schemaSel.value = String(schema.bedcode_id);
          renderFieldsPanel();
          renderGuardrails(); renderReplies();
          previewEl.textContent = `Loaded from captured packet #${pkt.id} (bedcode_id ${schema.bedcode_id} · ${schema.name}).\nOriginal hex (${Math.floor((pkt.hex || '').length / 2)} bytes):\n${pkt.hex || ''}`;
        } else {
          renderFieldsPanel();
          renderGuardrails(); renderReplies();
          previewEl.textContent = `No matching .bedins schema for packet #${pkt.id}; opened in Raw Hex mode.\n${pkt.hex || ''}`;
        }
        store.setState({
          alert: {
            kind: 'ok',
            text: schema
              ? `Opened packet #${pkt.id} in Inject window '${winName}' (${schema.bedcode_id} · ${schema.name}).`
              : `Opened packet #${pkt.id} in Raw Hex mode in Inject window '${winName}'.`,
          },
        });
      }
    } catch (err) {
      store.setState({ alert: { kind: 'err', text: err.message } });
    }
  }

  async function openFromAction(pkt, action) {
    if (!pkt || !action?.target_id) return;
    await initData();
    if (schemas.length === 0) {
      try {
        const sres = await drivers.inject.listSchemas();
        schemas = Array.isArray(sres.schemas) ? sres.schemas : [];
        clear(schemaSel);
        for (const sc of schemas) {
          schemaSel.appendChild(el('option', { value: String(sc.bedcode_id), text: `${sc.bedcode_id} · ${sc.name}` }));
        }
      } catch { /* ignore */ }
    }
    const targetId = Number(action.target_id);
    const schema = await drivers.inject.getSchema(targetId).catch(() => null);
    if (!schema) {
      await openFromPacket(pkt);
      return;
    }
    const extracted = extractActionBuilderFromPacket(pkt, schema, action);
    const capSrc = store.getState().capture?.source || '';
    const iface = store.getState().interfaces?.some((it) => it.name === capSrc)
      ? capSrc
      : (store.getState().interfaces?.[0]?.name || '');
    const winName = `${action.label.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 26)}-${pkt.id || jobs.size + 1}`;
    try {
      const res = await drivers.inject.saveJob({
        name: winName,
        iface,
        bedcode_id: targetId,
        use_raw_hex: 0,
        raw_hex: '',
        interval_ms: targetId === 5010 ? 100 : 1000,
        count: 0,
        fields: extracted.fields,
        vars: [],
      });
      if (Array.isArray(res.jobs)) {
        jobs.clear();
        for (const j of res.jobs) jobs.set(j.id, j);
      }
      if (res.id) {
        activeId = res.id;
        const job = jobs.get(res.id);
        if (job) {
          job.fields = extracted.fields;
          job.use_raw_hex = false;
          syncFormFromJob(job);
        }
        activeSchema = schema;
        renderTabs();
        renderVarsTable();
        schemaSel.value = String(schema.bedcode_id);
        renderFieldsPanel();
        renderGuardrails(); renderReplies();
        previewEl.textContent = `Action "${action.label}" from packet #${pkt.id}.\nFill any empty required fields, then click Build Hex or Send Once.`;
        store.setState({ alert: { kind: 'ok', text: `${action.label} pre-filled from packet #${pkt.id}.` } });
      }
    } catch (err) {
      store.setState({ alert: { kind: 'err', text: err.message } });
    }
  }

  return {
    el: root,
    openFromPacket,
    openFromAction,
    onShow() {
      initData();
      if (!pollTimer) pollTimer = setInterval(syncJobs, 800);
    },
    onHide() {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    },
  };
}
