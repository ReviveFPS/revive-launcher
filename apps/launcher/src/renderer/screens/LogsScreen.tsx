import { Button, Panel } from '@revive/ui';
import { useEffect, useRef, useState } from 'react';
import type { LauncherState } from '../../shared/api';
import { revive } from '../revive';

const MAX_CHARS = 512 * 1024;
const POLL_MS = 1000;

function levelClass(line: string): string {
  if (/\[(error|critical)\]/i.test(line)) return 'log__line log__line--error';
  if (/\[warn(ing)?\]/i.test(line)) return 'log__line log__line--warn';
  return 'log__line';
}

export function LogsScreen({ state }: { state: LauncherState }) {
  const [text, setText] = useState('');
  const [file, setFile] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);
  const cursor = useRef<{ file: string | null; offset: number }>({ file: null, offset: 0 });
  const box = useRef<HTMLPreElement>(null);

  // The parent remounts this screen when the install changes (key), so it always starts from scratch.
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const chunk = await revive.readLog(cursor.current.file, cursor.current.offset);
        if (!alive) return;
        cursor.current = { file: chunk.file, offset: chunk.offset };
        setFile(chunk.file);
        if (chunk.reset) setText(chunk.text);
        else if (chunk.text) setText((prev) => (prev + chunk.text).slice(-MAX_CHARS));
      } finally {
        if (alive) timer = setTimeout(tick, POLL_MS);
      }
    };
    void tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [text, follow]);

  const lines = text.split(/\r?\n/);

  return (
    <div className="logs">
      <Panel
        className="logs__panel"
        title="Game log"
        actions={
          <>
            <label className="toggle">
              <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
              Follow
            </label>
            <Button onClick={() => void navigator.clipboard.writeText(text)} disabled={!text}>
              Copy
            </Button>
            <Button onClick={() => void revive.openLogsFolder()} disabled={!state.install}>
              Open folder
            </Button>
          </>
        }
      >
        <p className="logs__file">{file ?? 'No log yet. Start the game once and its log appears here.'}</p>
        <pre className="log" ref={box}>
          {lines.map((line, i) => (
            <span key={i} className={levelClass(line)}>
              {line}
              {'\n'}
            </span>
          ))}
        </pre>
      </Panel>
    </div>
  );
}
