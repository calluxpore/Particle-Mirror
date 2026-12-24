import type { InstallationMode } from '../types/installation';

interface FpsCounterProps {
  fps: number;
  mode: InstallationMode;
  sceneName: string;
  accentColor: string;
  debugVisible: boolean;
}

export function FpsCounter({
  fps,
  mode,
  sceneName,
  accentColor,
  debugVisible,
}: FpsCounterProps) {
  const fpsClass = fps >= 50 ? 'fps-good' : fps >= 30 ? 'fps-warn' : 'fps-low';

  return (
    <div className="fps-hud" aria-label="Performance and status">
      <span className={`fps-value ${fpsClass}`}>{fps} FPS</span>
      <span className="hud-sep" />
      <span className="hud-status">
        <span
          className={`status-dot ${mode === 'ACTIVE' ? 'dot-active' : 'dot-idle'}`}
          style={
            mode === 'ACTIVE'
              ? { backgroundColor: accentColor, boxShadow: `0 0 10px ${accentColor}` }
              : undefined
          }
        />
        {mode}
      </span>
      <span className="hud-sep" />
      <span className="hud-scene">{sceneName}</span>
      <span className="hud-sep" />
      <span className={`hud-hint ${debugVisible ? 'hint-active' : ''}`}>[D] Debug</span>
    </div>
  );
}
