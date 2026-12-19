import { useId } from 'react';
import type { GameInstall } from '../shared/api';
import { SOURCE_LABEL } from './format';
import { revive } from './revive';

/**
 * Which Titanfall 2 copy Revive plays with: one radio button per copy found (EA app, Steam, a folder chosen before)
 * and "Other folder…", which opens the folder picker. Choosing takes effect at once. Used on the Play screen when
 * more than one copy is found and nothing is chosen yet, and in Settings.
 */
export function InstallChoice({
  installs,
  selected,
}: {
  installs: GameInstall[];
  selected: GameInstall | null;
}) {
  const name = useId();
  return (
    <div className="installs" role="radiogroup" aria-label="Titanfall 2 copy">
      {installs.map((i) => {
        const checked = selected?.dir === i.dir;
        return (
          <label key={i.dir} className={`install${checked ? ' install--selected' : ''}`}>
            <input
              type="radio"
              className="install__radio"
              name={name}
              checked={checked}
              onChange={() => void revive.selectInstall(i.dir)}
            />
            <span className="install__source">{SOURCE_LABEL[i.source]}</span>
            <span className="install__dir" title={i.dir}>
              {i.dir}
            </span>
          </label>
        );
      })}
      <label className="install">
        {/* Never stays checked: it only opens the picker, and the folder chosen there joins the list above. */}
        <input
          type="radio"
          className="install__radio"
          name={name}
          checked={false}
          onChange={() => void revive.browseForInstall()}
        />
        <span className="install__source">Other folder…</span>
        <span className="install__dir">Choose where Titanfall 2 is installed</span>
      </label>
    </div>
  );
}
