(function (root) {
  'use strict';

  const REQUIRED_ARRAYS = ['products', 'movements', 'clients', 'operators', 'requests', 'audit', 'counts'];
  const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

  function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function escapeHTML(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character]);
  }

  // Null is allowed here because JSON-backed optional fields in older exports can be null.
  // Required fields and structural positions are checked by the schema validators below.
  function validateTree(value, path = 'backup') {
    if (value === null && /\[\d+\]$/.test(path)) throw new Error(`Valor nulo inválido em ${path}.`);
    if (typeof value === 'number' && !Number.isSafeInteger(value)) {
      throw new Error(`Número inválido ou fora do limite seguro em ${path}.`);
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => validateTree(item, `${path}[${index}]`));
      return;
    }
    if (isRecord(value)) {
      for (const [key, child] of Object.entries(value)) {
        if (FORBIDDEN_KEYS.has(key)) throw new Error(`Campo não permitido em ${path}.${key}.`);
        validateTree(child, `${path}.${key}`);
      }
      return;
    }
    if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) {
      throw new Error(`Tipo inválido em ${path}.`);
    }
  }

  // Keep normalization and UPC-A/EAN-13 equivalence identical in the editor,
  // scanner and backup validator. The app currently accepts 8–14 numeric digits
  // without enforcing a check digit; preserve that existing compatibility.
  function normalizeEan(value) {
    return String(value ?? '').replace(/\s/g, '');
  }

  function validEan(value) {
    return /^\d{8,14}$/.test(value);
  }

  function validExpiry(value) {
    if (value === undefined || value === null || value === '') return true;
    if (typeof value !== 'string') return false;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return false;
    const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
    if (year < 1 || month < 1 || month > 12) return false;
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    return day >= 1 && day <= days[month - 1];
  }

  function eanKey(value) {
    const normalized = normalizeEan(value);
    return normalized.length === 13 && normalized[0] === '0' ? normalized.slice(1) : normalized;
  }

  function equivalentEan(left, right) {
    const leftKey = eanKey(left);
    return !!leftKey && leftKey === eanKey(right);
  }

  function requireString(record, key, path, optional = false) {
    const value = record[key];
    if (optional && (value === undefined || value === null)) return;
    if (typeof value !== 'string') throw new Error(`Campo ${path}.${key} precisa ser texto.`);
  }

  function requireArray(record, key, path) {
    if (!Array.isArray(record[key])) throw new Error(`Campo ${path}.${key} precisa ser uma lista.`);
  }

  function requireNonNegativeInteger(record, key, path, optional = false) {
    const value = record[key];
    if (optional && (value === undefined || value === null)) return;
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`Campo ${path}.${key} precisa ser um inteiro não negativo dentro do limite seguro.`);
    }
  }

  function requireSignedInteger(record, key, path, optional = false) {
    const value = record[key];
    if (optional && (value === undefined || value === null)) return;
    if (!Number.isSafeInteger(value)) throw new Error(`Campo ${path}.${key} precisa ser um inteiro dentro do limite seguro.`);
  }

  function requireId(record, key, path) {
    requireString(record, key, path);
    if (!record[key].trim()) throw new Error(`Campo ${path}.${key} não pode ficar vazio.`);
  }

  function ensureUnique(items, path, label = 'id') {
    const seen = new Set();
    items.forEach((item, index) => {
      const value = item[label];
      if (seen.has(value)) throw new Error(`Campo duplicado ${path}[${index}].${label}.`);
      seen.add(value);
    });
  }

  function validateBackup(data) {
    if (!isRecord(data)) throw new Error('Estrutura de backup inválida.');
    validateTree(data);
    for (const key of REQUIRED_ARRAYS) requireArray(data, key, 'backup');
    if (!isRecord(data.settings)) throw new Error('Campo backup.settings precisa ser um objeto.');
    if ('operator' in data.settings) requireString(data.settings, 'operator', 'backup.settings', true);
    if ('metadata' in data && data.metadata !== null && !isRecord(data.metadata)) {
      throw new Error('Campo backup.metadata precisa ser um objeto.');
    }

    const seenEans = new Map();
    data.products.forEach((product, index) => {
      const path = `backup.products[${index}]`;
      if (!isRecord(product)) throw new Error(`Produto inválido em ${path}.`);
      requireId(product, 'id', path);
      requireString(product, 'description', path);
      requireArray(product, 'batches', path);
      for (const key of ['category', 'unit', 'sku', 'ean', 'clientId', 'location', 'masterEan', 'notes']) {
        requireString(product, key, path, true);
      }
      for (const key of ['ean', 'masterEan']) {
        const code = normalizeEan(product[key]);
        if (!code) continue;
        if (!validEan(code)) throw new Error(`EAN/GTIN inválido em ${path}.${key}.`);
        const canonical = eanKey(code);
        if (seenEans.has(canonical)) {
          throw new Error(`EAN duplicado em ${path}.${key}; já consta em ${seenEans.get(canonical)}.`);
        }
        seenEans.set(canonical, `${path}.${key}`);
      }
      for (const key of ['minStock', 'masterQty']) requireNonNegativeInteger(product, key, path, true);
      ensureUnique(product.batches.filter(batch => isRecord(batch) && typeof batch.id === 'string' && batch.id), `${path}.batches`);
      product.batches.forEach((batch, batchIndex) => {
        const batchPath = `${path}.batches[${batchIndex}]`;
        if (!isRecord(batch)) throw new Error(`Lote inválido em ${batchPath}.`);
        requireNonNegativeInteger(batch, 'qty', batchPath);
        for (const key of ['id', 'lot', 'expiry', 'location']) requireString(batch, key, batchPath, true);
        if (batch.expiry !== undefined && batch.expiry !== null && !validExpiry(batch.expiry)) {
          throw new Error(`Validade inválida em ${batchPath}.expiry; use YYYY-MM-DD válido ou deixe vazio.`);
        }
        if (batch.id !== undefined && batch.id !== null && !batch.id.trim()) {
          throw new Error(`Campo ${batchPath}.id não pode ficar vazio.`);
        }
      });
    });
    ensureUnique(data.products, 'backup.products');
    // Batch IDs are referenced by movement history and therefore share one global namespace.
    ensureUnique(data.products.flatMap(product => product.batches)
      .filter(batch => isRecord(batch) && typeof batch.id === 'string' && batch.id), 'backup.products.batches');

    data.clients.forEach((item, index) => {
      const path = `backup.clients[${index}]`;
      if (!isRecord(item)) throw new Error(`Cliente inválido em ${path}.`);
      requireId(item, 'id', path);
      requireString(item, 'name', path);
      requireString(item, 'contact', path, true);
    });
    ensureUnique(data.clients, 'backup.clients');

    data.operators.forEach((item, index) => {
      const path = `backup.operators[${index}]`;
      if (!isRecord(item)) throw new Error(`Operador inválido em ${path}.`);
      requireId(item, 'id', path);
      requireString(item, 'name', path);
    });
    ensureUnique(data.operators, 'backup.operators');

    // A product may retain a clientId after that client was deleted. Preserve this
    // historical orphan reference verbatim; do not synthesize a client or clear it.

    data.movements.forEach((item, index) => {
      const path = `backup.movements[${index}]`;
      if (!isRecord(item)) throw new Error(`Movimentação inválida em ${path}.`);
      requireId(item, 'productId', path);
      for (const key of ['id', 'sku', 'type', 'lot', 'batchId', 'operator', 'note', 'at']) requireString(item, key, path, true);
      requireNonNegativeInteger(item, 'qty', path, true);
      requireSignedInteger(item, 'delta', path, true);
      // Movements and batch references are permanent history: deleting a product or lot
      // intentionally does not delete its old movement records.
    });
    ensureUnique(data.movements.filter(item => isRecord(item) && typeof item.id === 'string'), 'backup.movements');

    data.requests.forEach((item, index) => {
      const path = `backup.requests[${index}]`;
      if (!isRecord(item)) throw new Error(`Solicitação inválida em ${path}.`);
      requireId(item, 'productId', path);
      for (const key of ['id', 'type', 'operator', 'note', 'status', 'at', 'updatedAt']) requireString(item, key, path, true);
      // Requests can remain after the referenced product is deleted, by design.
    });
    ensureUnique(data.requests.filter(item => isRecord(item) && typeof item.id === 'string'), 'backup.requests');

    data.audit.forEach((item, index) => {
      const path = `backup.audit[${index}]`;
      if (!isRecord(item)) throw new Error(`Auditoria inválida em ${path}.`);
      for (const key of ['id', 'action', 'detail', 'at']) requireString(item, key, path, true);
    });

    data.counts.forEach((item, index) => {
      const path = `backup.counts[${index}]`;
      if (!isRecord(item)) throw new Error(`Conferência inválida em ${path}.`);
      requireArray(item, 'items', path);
      for (const key of ['id', 'at', 'operator']) requireString(item, key, path, true);
      item.items.forEach((count, countIndex) => {
        const countPath = `${path}.items[${countIndex}]`;
        if (!isRecord(count)) throw new Error(`Item de conferência inválido em ${countPath}.`);
        requireId(count, 'productId', countPath);
        requireString(count, 'description', countPath);
        requireNonNegativeInteger(count, 'recorded', countPath);
        requireNonNegativeInteger(count, 'counted', countPath);
        requireSignedInteger(count, 'difference', countPath);
      });
    });
    ensureUnique(data.counts.filter(item => isRecord(item) && typeof item.id === 'string'), 'backup.counts');
    return true;
  }

  function prepareBackup(data, keys, defaults, dataVersion) {
    validateBackup(data);
    const prepared = {};
    for (const key of keys) {
      if (key === 'metadata') prepared[key] = { ...(data.metadata || defaults.metadata), version: dataVersion };
      else if (key === 'settings') prepared[key] = { ...defaults.settings, ...data.settings };
      else prepared[key] = data[key] === undefined ? JSON.parse(JSON.stringify(defaults[key])) : JSON.parse(JSON.stringify(data[key]));
    }
    // Nulls in known optional fields are treated like omitted values; older exports may contain them.
    // Reserve every supplied ID before generating any legacy ID so an early missing ID
    // cannot take an ID that appears later in the backup (including another product).
    const usedBatchIds = new Set(prepared.products.flatMap(product => product.batches)
      .map(batch => batch.id).filter(id => typeof id === 'string' && id));
    const allocateLegacyBatchId = (productIndex, batchIndex) => {
      const base = `legacy-batch-${productIndex}-${batchIndex}`;
      let candidate = base, suffix = 1;
      while (usedBatchIds.has(candidate)) candidate = `${base}-${suffix++}`;
      usedBatchIds.add(candidate);
      return candidate;
    };
    prepared.products = prepared.products.map((product, productIndex) => ({
      ...product,
      category: product.category ?? '',
      unit: product.unit || 'un.',
      minStock: Number.isSafeInteger(product.minStock) ? product.minStock : 0,
      masterQty: Number.isSafeInteger(product.masterQty) ? product.masterQty : 0,
      sku: product.sku ?? '', ean: normalizeEan(product.ean), clientId: product.clientId ?? '',
      location: product.location ?? '', masterEan: normalizeEan(product.masterEan), notes: product.notes ?? '',
      batches: product.batches.map((batch, batchIndex) => ({
        ...batch,
        id: batch.id || allocateLegacyBatchId(productIndex, batchIndex),
        lot: batch.lot ?? '', expiry: batch.expiry ?? '', location: batch.location ?? ''
      }))
    }));
    prepared.settings = { ...defaults.settings, ...prepared.settings, operator: prepared.settings.operator ?? '' };
    const nullableStrings = {
      movements: new Set(['id', 'sku', 'type', 'lot', 'batchId', 'operator', 'note', 'at']),
      clients: new Set(['contact']),
      operators: new Set(),
      requests: new Set(['id', 'type', 'operator', 'note', 'status', 'at', 'updatedAt']),
      audit: new Set(['id', 'action', 'detail', 'at']),
      counts: new Set(['id', 'at', 'operator'])
    };
    for (const key of Object.keys(nullableStrings)) {
      prepared[key] = prepared[key].map(item => {
        if (!isRecord(item)) return item;
        const copy = { ...item };
        for (const field of nullableStrings[key]) if (copy[field] === null) copy[field] = '';
        if (Array.isArray(copy.items)) copy.items = copy.items.map(count => ({
          ...count,
          productId: count.productId ?? '', description: count.description ?? ''
        }));
        return copy;
      });
    }
    return prepared;
  }

  function commitBackup(data, keys, defaults, dataVersion, storage) {
    const prepared = prepareBackup(data, keys, defaults, dataVersion);
    const before = {};
    // Snapshot completo antes da primeira escrita; erro de leitura não pode deixar restauração parcial.
    for (const key of keys) before[key] = storage.getItem(key);
    const written = [];
    try {
      for (const key of keys) {
        const value = JSON.stringify(prepared[key]);
        storage.setItem(key, value);
        written.push({key, value});
      }
    } catch (error) {
      let rollbackFailed = false;
      for (const {key, value} of written.reverse()) {
        try {
          if (storage.getItem(key) !== value) { rollbackFailed = true; continue; }
          if (before[key] === null) storage.removeItem(key);
          else storage.setItem(key, before[key]);
        } catch (_) { rollbackFailed = true; }
      }
      if (rollbackFailed) error.message += ' A recuperação automática do armazenamento também falhou.';
      throw error;
    }
    return prepared;
  }

  const api = { escapeHTML, normalizeEan, validEan, validExpiry, eanKey, equivalentEan, validateBackup, prepareBackup, commitBackup };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.LuminaBackupSecurity = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
