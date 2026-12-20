export function InvitationTile() {
  return (
    <span className="tile mail-tile" aria-hidden="true">
      <svg width="72%" height="72%" viewBox="0 0 32 32" fill="none">
        <rect x="3" y="7" width="26" height="19" rx="5" fill="white" />
        <path d="m5 10 9 7a3.3 3.3 0 0 0 4 0l9-7" stroke="#8765eb" strokeWidth="2.2" strokeLinecap="round" />
      </svg>
    </span>
  );
}

export function DirectActions({ reply, decline, busy = false }) {
  return (
    <>
      <small>回复后双方才能继续聊，不会自动加好友。婉拒后对方不能再发私信。</small>
      <div className="request-actions">
        <button disabled={busy} onClick={decline}>
          婉拒
        </button>
        <button className="primary" disabled={busy} onClick={reply}>
          回复
        </button>
      </div>
    </>
  );
}
