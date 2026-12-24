interface CornerControlsProps {
  isFullscreen: boolean;
  audioPlaying: boolean;
  accentColor: string;
  onToggleFullscreen: () => void;
  onToggleAudio: () => void;
}

export function CornerControls({
  isFullscreen,
  audioPlaying,
  accentColor,
  onToggleFullscreen,
  onToggleAudio,
}: CornerControlsProps) {
  return (
    <div className="corner-controls" role="group" aria-label="Installation controls">
      <button
        type="button"
        className={`corner-icon-btn ${audioPlaying ? 'is-active' : ''}`}
        onClick={onToggleAudio}
        aria-label="Toggle music"
        aria-pressed={audioPlaying}
        title={audioPlaying ? 'Mute ambient music (M)' : 'Enable ambient music (M)'}
        style={
          audioPlaying
            ? {
                borderColor: `${accentColor}66`,
                boxShadow: `0 0 18px ${accentColor}33, 0 8px 24px rgba(0, 0, 0, 0.4)`,
              }
            : undefined
        }
      >
        {audioPlaying ? (
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" fillOpacity="0.16" />
            <path className="sound-wave wave-1" d="M15.5 8.5a5 5 0 0 1 0 7" />
            <path className="sound-wave wave-2" d="M18.8 5.8a9 9 0 0 1 0 12.4" />
          </svg>
        ) : (
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
            <line x1="22" y1="9" x2="16" y2="15" />
            <line x1="16" y1="9" x2="22" y2="15" />
          </svg>
        )}
      </button>

      <button
        type="button"
        className={`corner-icon-btn ${isFullscreen ? 'is-active' : ''}`}
        onClick={onToggleFullscreen}
        aria-label="Toggle fullscreen"
        aria-pressed={isFullscreen}
        title={isFullscreen ? 'Exit fullscreen (F)' : 'Enter fullscreen (F)'}
        style={
          isFullscreen
            ? {
                borderColor: `${accentColor}66`,
                boxShadow: `0 0 18px ${accentColor}33, 0 8px 24px rgba(0, 0, 0, 0.4)`,
              }
            : undefined
        }
      >
        {isFullscreen ? (
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M9 3v4a2 2 0 0 1-2 2H3" />
            <path d="M15 3v4a2 2 0 0 0 2 2h4" />
            <path d="M9 21v-4a2 2 0 0 0-2-2H3" />
            <path d="M15 21v-4a2 2 0 0 1 2-2h4" />
          </svg>
        ) : (
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M3 9V5a2 2 0 0 1 2-2h4" />
            <path d="M21 9V5a2 2 0 0 0-2-2h-4" />
            <path d="M3 15v4a2 2 0 0 0 2 2h4" />
            <path d="M21 15v4a2 2 0 0 1-2 2h-4" />
          </svg>
        )}
      </button>
    </div>
  );
}
