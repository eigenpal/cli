import { execFile } from 'node:child_process';

/** Open a URL in the default browser. Failures are ignored; callers print the URL too. */
export function openBrowser(url: string): void {
  // execFile, not exec: the URL must never be parsed by a shell.
  const [cmd, args]: [string, string[]] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]];
  execFile(cmd, args, () => {});
}
