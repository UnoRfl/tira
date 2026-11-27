import type { MouseEvent } from 'react';

/** Hero art: a court seen from behind the baseline; lines draw in, a ball rallies over the net with a ground shadow and bounce ripples. */
export function Rally({ label }: { label: string }) {
  const arc = 'M185 252 Q215 -20 275 92 Q240 10 185 252';
  const loop = { dur: '3.2s', repeatCount: 'indefinite' } as const;
  return (
    <svg className="rally" viewBox="0 0 460 300" role="img" aria-label={label}>
      <defs>
        <linearGradient id="rl-floor" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stopColor="#1E6B47" stopOpacity=".7" /><stop offset=".6" stopColor="#1E6B47" stopOpacity=".18" /><stop offset="1" stopColor="#1E6B47" stopOpacity="0" /></linearGradient>
        <linearGradient id="rl-sweep" x1="0" x2="1"><stop offset="0" stopColor="#C8F169" stopOpacity="0" /><stop offset=".5" stopColor="#C8F169" stopOpacity=".22" /><stop offset="1" stopColor="#C8F169" stopOpacity="0" /></linearGradient>
        <linearGradient id="rl-trail" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stopColor="#5BE38A" stopOpacity=".1" /><stop offset=".5" stopColor="#8EEA72" stopOpacity=".8" /><stop offset="1" stopColor="#C8F169" stopOpacity=".2" /></linearGradient>
        <radialGradient id="rl-ball" cx=".35" cy=".32" r=".75"><stop offset="0" stopColor="#F4FFD0" /><stop offset=".5" stopColor="#C8F169" /><stop offset="1" stopColor="#5E9A2E" /></radialGradient>
        <pattern id="rl-mesh" width="7" height="7" patternUnits="userSpaceOnUse"><path d="M0 0L7 7M7 0L0 7" stroke="#C8F169" strokeOpacity=".4" strokeWidth=".6" /></pattern>
        <clipPath id="rl-clip"><polygon points="20,270 440,270 330,60 130,60" /></clipPath>
      </defs>
      <polygon points="20,270 440,270 330,60 130,60" fill="url(#rl-floor)" className="late" style={{ animationDelay: '900ms' }} />
      <g clipPath="url(#rl-clip)"><rect x="-200" y="40" width="180" height="250" fill="url(#rl-sweep)"><animate attributeName="x" values="-220;480" dur="5s" repeatCount="indefinite" /></rect></g>
      <g fill="none" stroke="#F4F1E8" strokeWidth="1.5" strokeLinejoin="round">
        <polygon className="ln" points="20,270 440,270 330,60 130,60" style={{ animationDelay: '300ms' }} />
        <path className="ln" d="M67 180H393M103 112H357M230 270V180M230 112V60" style={{ animationDelay: '700ms' }} />
      </g>
      <g className="late" style={{ animationDelay: '1200ms' }}>
        <rect x="88" y="114" width="284" height="26" fill="url(#rl-mesh)" />
        <path d="M88 140H372" stroke="#F4F1E8" strokeWidth="1" strokeOpacity=".5" />
        <path d="M86 114H374" stroke="#C8F169" strokeWidth="2.5" />
        <path d="M88 141V110M372 141V110" stroke="#F4F1E8" strokeWidth="2.5" strokeLinecap="round" />
      </g>
      <g className="late" style={{ animationDelay: '1500ms' }}>
        <path d={arc} fill="none" stroke="url(#rl-trail)" strokeWidth="1.3" strokeDasharray="2 7" />
        <ellipse cx="185" cy="260" rx="0" ry="0" fill="none" stroke="#C8F169" strokeWidth="1.2">
          <animate attributeName="rx" values="0;28;28" keyTimes="0;.2;1" {...loop} />
          <animate attributeName="ry" values="0;8;8" keyTimes="0;.2;1" {...loop} />
          <animate attributeName="opacity" values="1;0;0" keyTimes="0;.2;1" {...loop} />
        </ellipse>
        <ellipse cx="275" cy="97" rx="0" ry="0" fill="none" stroke="#C8F169" strokeWidth="1">
          <animate attributeName="rx" values="0;0;16;16" keyTimes="0;.5;.66;1" {...loop} />
          <animate attributeName="ry" values="0;0;4;4" keyTimes="0;.5;.66;1" {...loop} />
          <animate attributeName="opacity" values="0;1;0;0" keyTimes="0;.5;.66;1" {...loop} />
        </ellipse>
        <ellipse rx="12" ry="3.5" fill="#000" opacity=".6">
          <animateMotion path="M185 260 L275 97 L185 260" calcMode="linear" keyPoints="0;0.5;1" keyTimes="0;0.5;1" {...loop} />
          <animate attributeName="rx" values="12;6;5;5;12" keyTimes="0;.25;.5;.75;1" {...loop} />
          <animate attributeName="opacity" values=".6;.15;.45;.15;.6" keyTimes="0;.25;.5;.75;1" {...loop} />
        </ellipse>
        <g>
          <animateMotion path={arc} calcMode="linear" keyPoints="0;0.5;1" keyTimes="0;0.5;1" {...loop} />
          <g>
            <animateTransform attributeName="transform" type="scale" values="1;.7;.45;.7;1" keyTimes="0;.25;.5;.75;1" {...loop} />
            <circle r="12" fill="url(#rl-ball)" />
            <g fill="#4E7A22" opacity=".75">
              <animateTransform attributeName="transform" type="rotate" from="0" to="360" dur=".9s" repeatCount="indefinite" />
              <circle cx="-4" cy="-4" r="1.5" /><circle cx="4" cy="-3" r="1.5" /><circle cx="0" cy="3" r="1.5" /><circle cx="-6" cy="3" r="1.1" /><circle cx="6" cy="4" r="1.1" />
            </g>
          </g>
        </g>
      </g>
    </svg>
  );
}

/** Feeds the cursor position to a `.glow` layer (desktop grid highlight). */
export function glowMove(e: MouseEvent<HTMLElement>) {
  const el = e.currentTarget, r = el.getBoundingClientRect();
  el.style.setProperty('--mx', `${e.clientX - r.left}px`);
  el.style.setProperty('--my', `${e.clientY - r.top}px`);
}
