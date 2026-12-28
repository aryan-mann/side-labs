// Optional adapter. The consuming app owns its MCP server and transport.
export function registerBuilderResources(server, runtime) {
  const files = {
    ...runtime.generateDocs().files,
    'artifacts.d.ts': runtime.generateTypes(),
    'manifest.json': JSON.stringify(runtime.config, null, 2),
  };
  for (const [name, text] of Object.entries(files)) {
    const uri = `artifact-docs://runtime/${name}`;
    const mimeType = name.endsWith('.md')
      ? 'text/markdown'
      : name.endsWith('.json')
        ? 'application/json'
        : 'text/plain';
    server.registerResource(name, uri, { mimeType }, async () => ({ contents: [{ uri, mimeType, text }] }));
  }
}
