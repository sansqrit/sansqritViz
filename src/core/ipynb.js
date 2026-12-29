/**
 * src/core/ipynb.js — Zero-dependency two-way Jupyter Notebook (.ipynb, nbformat 4.5)
 * <-> Sansqrit Notebook (.sqnb, sansqrit.notebook/1) converter.
 */

function joinSource(src) {
  if (Array.isArray(src)) return src.join('');
  return String(src ?? '');
}

function splitLines(text) {
  const s = String(text ?? '');
  if (!s) return [];
  const raw = s.split('\n');
  return raw.map((line, i) => (i < raw.length - 1 ? `${line}\n` : line));
}

function detectCellLang(source, defaultLang = 'python') {
  const trimmed = source.trim();
  if (/^%%?(qasm|openqasm)\b/i.test(trimmed) || /^OPENQASM\s+[23]/m.test(trimmed)) return 'qasm';
  if (/^%%?(dsl|sq)\b/i.test(trimmed)) return 'dsl';
  if (/^%%?ibm\b/i.test(trimmed)) return 'qasm';
  return defaultLang;
}

function importOutputs(outputs) {
  if (!Array.isArray(outputs) || !outputs.length) return undefined;
  const streams = [];
  let result = null;
  let error = null;
  for (const out of outputs) {
    if (!out || typeof out !== 'object') continue;
    if (out.output_type === 'stream') {
      streams.push({ type: out.name === 'stderr' ? 'stderr' : 'stdout', text: joinSource(out.text) });
    } else if (out.output_type === 'execute_result' || out.output_type === 'display_data') {
      const plain = out.data && out.data['text/plain'];
      if (plain !== undefined) result = joinSource(plain);
    } else if (out.output_type === 'error') {
      error = Array.isArray(out.traceback) && out.traceback.length
        ? out.traceback.join('\n').replace(/\x1b\[[0-9;]*m/g, '')
        : `${out.ename || 'Error'}: ${out.evalue || ''}`;
    }
  }
  if (!streams.length && result === null && !error) return undefined;
  return { status: error ? 'error' : 'ok', streams, result, error, backend: 'Imported (.ipynb)', at: Date.now() };
}

/** Convert Jupyter .ipynb (JSON string or parsed object) into a Sansqrit .sqnb object. */
export function fromIpynb(input, title = 'Imported Jupyter Notebook') {
  const doc = typeof input === 'string' ? JSON.parse(input) : input;
  if (!doc || !Array.isArray(doc.cells)) throw new Error('Invalid .ipynb file: missing "cells" array.');
  const defaultLang = doc.metadata?.sansqrit?.defaultLanguage || 'python';
  const cells = doc.cells.map((c, idx) => {
    const rawSrc = joinSource(c.source);
    const id = c.id || `nb_${idx + 1}`;
    if (c.cell_type === 'markdown' || c.cell_type === 'raw') {
      return { id, type: 'markdown', source: rawSrc };
    }
    const lang = c.metadata?.sansqrit_language || detectCellLang(rawSrc, defaultLang);
    const source = rawSrc.replace(/^%%(qasm|openqasm|dsl)\s*\r?\n/i, '');
    const out = importOutputs(c.outputs);
    return {
      id,
      type: 'code',
      language: lang,
      source,
      ...(c.execution_count != null ? { executionCount: c.execution_count } : {}),
      ...(out ? { outputs: out } : {}),
    };
  });
  return {
    format: 'sansqrit.notebook/1',
    title: doc.metadata?.title || title.replace(/\.ipynb$/i, ''),
    defaultLanguage: defaultLang,
    settings: { shots: 1024, seed: 1, ...(doc.metadata?.sansqrit?.settings || {}) },
    cells,
  };
}

function exportOutputs(o) {
  if (!o) return [];
  const outs = [];
  for (const s of o.streams || []) {
    outs.push({ output_type: 'stream', name: s.type === 'stderr' ? 'stderr' : 'stdout', text: splitLines(s.text) });
  }
  if (o.counts && Object.keys(o.counts).length) {
    outs.push({
      output_type: 'execute_result',
      execution_count: null,
      metadata: {},
      data: { 'text/plain': splitLines(JSON.stringify(o.counts, null, 2)), 'application/json': o.counts },
    });
  } else if (o.result !== undefined && o.result !== null) {
    outs.push({
      output_type: 'execute_result',
      execution_count: null,
      metadata: {},
      data: { 'text/plain': splitLines(typeof o.result === 'string' ? o.result : JSON.stringify(o.result, null, 2)) },
    });
  }
  if (o.error) {
    outs.push({ output_type: 'error', ename: 'ExecutionError', evalue: String(o.error).split('\n')[0], traceback: splitLines(String(o.error)) });
  }
  return outs;
}

/** Convert a Sansqrit .sqnb object into a valid Jupyter Notebook (.ipynb nbformat 4.5) object. */
export function toIpynb(nb) {
  const cells = (nb?.cells || []).map((c, idx) => {
    const id = String(c.id || `cell_${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, '_');
    if (c.type === 'markdown') {
      return { id, cell_type: 'markdown', metadata: {}, source: splitLines(c.source) };
    }
    const lang = c.language || nb?.defaultLanguage || 'python';
    let src = String(c.source || '');
    if (lang === 'qasm' && !/^%%?(qasm|ibm)\b/i.test(src.trim())) src = `%%qasm\n${src}`;
    if (lang === 'dsl' && !/^%%?(dsl|sq)\b/i.test(src.trim())) src = `%%dsl\n${src}`;
    return {
      id,
      cell_type: 'code',
      execution_count: c.executionCount ?? null,
      metadata: { sansqrit_language: lang },
      source: splitLines(src),
      outputs: exportOutputs(c.outputs),
    };
  });
  return {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      title: nb?.title || 'Sansqrit Notebook',
      kernelspec: { display_name: 'Python 3 (Sansqrit)', language: 'python', name: 'python3' },
      language_info: { name: 'python', file_extension: '.py', mimetype: 'text/x-python' },
      sansqrit: { format: 'sansqrit.notebook/1', defaultLanguage: nb?.defaultLanguage || 'qasm', settings: nb?.settings || { shots: 1024, seed: 1 } },
    },
    cells,
  };
}
