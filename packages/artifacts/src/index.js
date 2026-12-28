import { FORMAT, check, link, token, validateConfig } from './contract.js';
import { buildRuntime, standaloneHTML } from './bundle.js';
import { generateDocs } from './docs.js';
export { registerBuilderResources } from './mcp.js';
import { generateTypes } from './link.js';
import { createAPI } from './api.js';
export * from './providers.js';
import { compilePackage } from './compile.js';
export {
  BrowserStorage,
  DemoIdentity,
  HostIdentity,
  LocalDBKeyValueStorage,
  ReadAction,
} from './contract.js';

export function AppRuntime(options = {}) {
  const config = validateConfig(options);
  const buildOptions = {
    root: options.root ?? process.cwd(),
    libraries: (options.libraries ?? []).map(({ url }) => ({ url })),
    css: options.css ?? '',
    loadCdn: options.loadCdn,
  };
  let prepared;
  const prepare = () => (prepared ??= buildRuntime(config, buildOptions));
  const runtime = Object.freeze({
    config,
    prepare,
    serveAPI: createAPI(options),
    generateTypes: () => generateTypes(config),
    generateDocs: (options) => generateDocs(config, options),
    buildArtifact(input) {
      return compilePackage(config, input);
    },
    check(artifact, grants = {}) {
      return link(config, artifact, grants);
    },
    async serveBundle({ revision, ifNoneMatch } = {}) {
      const bundle = await prepare();
      if (revision !== undefined && revision !== bundle.revision)
        return new Response('Unknown runtime version', { status: 404 });
      const etag = `"${bundle.revision}"`;
      const headers = {
        'Content-Type': 'text/javascript; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        ETag: etag,
        'Cache-Control': revision ? 'private, max-age=31536000, immutable' : 'private, no-cache',
      };
      return ifNoneMatch === etag
        ? new Response(null, { status: 304, headers })
        : new Response(bundle.source, { headers });
    },
    async export(artifact, { format = 'json', artifactId, grants = {} } = {}) {
      if (format === 'html') return runtime.exportHTML(artifact, { artifactId, grants });
      check(format === 'json', 'Expected json or html.');
      // Exporting a code package does not authorize it to run. Only include
      // fields belonging to the portable format, never host-specific options.
      const { code, source, libraries, requires, versions } = artifact;
      link(config, artifact, requires);
      return JSON.stringify({ format: FORMAT, code, source, libraries, requires, versions }, null, 2);
    },
    async exportHTML(artifact, { artifactId, grants = {} }) {
      const access = link(config, artifact, grants);
      check(
        token(artifactId) && !access.actions.length,
        'Standalone exports require a valid artifact ID and no host read actions.',
      );
      check(
        !access.browserStorage &&
          !Object.keys(access.methods).length &&
          !(access.kv && config.plugins.some((p) => p.kind === 'kv' && p.provider !== 'local')),
        'Standalone export cannot satisfy a host API dependency.',
      );
      check(
        !access.identity || config.plugins.some((p) => p.provider === 'demo'),
        'Standalone export cannot provide host identity.',
      );
      const { format, code, libraries, requires } = artifact;
      return standaloneHTML(
        await prepare(),
        { format, code, libraries, requires },
        { artifactId, environment: 'standalone', grants: access },
      );
    },
  });
  return runtime;
}
