const demos = new Map([
  ['block-editor', ['Select text to format it, drag a block or type / on a new line.', 'dev']],
  ['annotate', ['Write on the practice sheet or open your own PDF. Your file stays in this tab.', 'dev:annotate']],
  ['meta-harness', ['Try a tool call, interrupt a stream or queue a message while approval is pending.', 'demo:meta-harness']],
]);
const tabs = document.querySelector('.libraries');
const repo = 'https://github.com/aryan-mann/side-labs';

/** Load each demo once. Keep unsaved edits and live conversations when switching. */
function showDemo() {
  const hash = location.hash.slice(1);
  const name = demos.has(hash) ? hash : 'block-editor';
  const [tip, command] = demos.get(name);
  for (const link of tabs.children) {
    if (link.hash === '#' + name) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  document.querySelector('#tip').textContent = tip;
  document.querySelector('#command').textContent = 'pnpm run ' + command;
  document.querySelector('#guide').href = repo + '/tree/main/packages/' + name;
  document.querySelector('#release').href = repo + '/releases/tag/' + name + '-v0.0.1';
  document.querySelector('#full').href = './' + name + '/';
  document.querySelector('#licenses').href = './' + name + '/licenses.txt';
  const stage = document.querySelector('.stage');
  if (!stage.querySelector('iframe[name="' + name + '"]')) {
    const frame = document.createElement('iframe');
    frame.title = tabs.querySelector('[aria-current]').textContent.trim() + ' playground';
    frame.name = name;
    frame.src = './' + name + '/?embed';
    stage.append(frame);
  }
  for (const frame of stage.querySelectorAll('iframe')) frame.hidden = frame.name !== name;
}
showDemo();
if (demos.has(location.hash.slice(1))) tabs.scrollIntoView();
window.addEventListener('hashchange', showDemo);
for (const button of document.querySelectorAll('details button')) {
  /** Fall back to selecting the command if browser clipboard access is unavailable. */
  button.addEventListener('click', async () => {
    const code = button.querySelector('code');
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.dataset.copied = '';
      setTimeout(() => delete button.dataset.copied, 1400);
    } catch {
      window.getSelection().selectAllChildren(code);
    }
  });
}
