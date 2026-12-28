import config from 'runtime:compiler-config';
import { compilePackage } from '../compile.js';
import { fields } from '../contract.js';

// One disposable worker per compilation. Never accept caller-supplied JS, grants or configuration.
self.onmessage = ({ data }) => {
  const id = data?.id;
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(id)) return;
  try {
    const browser = config.plugins.some((p) => p.kind === 'browserStorage') && data.browserStorage === true;
    const storage =
      config.plugins.some((p) => p.kind === 'kv' && p.provider === 'callback') && data.storage === true;
    if (
      !fields(
        data,
        browser
          ? ['id', 'source', 'browserStorage']
          : storage
            ? ['id', 'source', 'storage']
            : ['id', 'source'],
      )
    )
      throw new Error('Expected only id and TSX source.');
    const requires = browser
      ? { browserStorage: true }
      : storage
        ? { kv: { scope: 'shared', writers: 'all' } }
        : {};
    const pkg = compilePackage(config, { source: data.source, requires });
    self.postMessage({ id, pkg });
  } catch (error) {
    self.postMessage({ id, error: (error.message || 'Compilation failed.').slice(0, 500) });
  }
};
