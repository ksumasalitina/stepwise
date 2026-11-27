import React from 'react';

export function Empty({ title, children }) {
  return <div className="card empty"><h2 style={{ fontSize: 18 }}>{title}</h2><div className="muted" style={{ lineHeight: 1.6 }}>{children}</div></div>;
}

export const fmtDate = (t) => (t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
