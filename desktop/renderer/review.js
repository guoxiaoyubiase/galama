// Runs in the trusted Desktop renderer, not in the Galama iframe. Reuse the
// pinned client's V4 provider, live store and interaction dialogs, including
// project grants, mode confirmation, draft handling and plan review.
function GalamaDesktop({ project }) {
  const [request, setRequest] = Q.useState(null);
  const frame = Q.useRef(null);
  Q.useLayoutEffect(() => {
    // Keep the current draft mounted while a native form owns keyboard input.
    const view = frame.current;
    if (!view || !request) return;
    view.inert = true;
    return () => {
      view.inert = false;
    };
  }, [request]);
  const close = Q.useCallback(() => {
    setRequest(null);
    window.dispatchEvent(new Event('galama:review-closed'));
  }, []);
  Q.useEffect(() => {
    const receive = e => {
      if (typeof e.detail !== 'string') return;
      const next = JSON.parse(e.detail);
      if (next?.sessionId && next.command && next.id && next.workspacePath)
        setRequest(previous => previous || next);
    };
    window.addEventListener('galama:review', receive);
    return () => window.removeEventListener('galama:review', receive);
  }, []);
  return $.jsxs('div', {
    className: 'relative flex min-h-0 flex-1 flex-col',
    children: [
      $.jsx('iframe', {
        ref: frame,
        'data-galama-main': 'true',
        'data-project': project,
        title: '小狐娘',
        src: './galama/index.html',
        sandbox: 'allow-scripts',
        style: { display: 'block', flex: '1 1 0%', width: '100%', minHeight: 0, border: 'none' },
      }),
      request ? $.jsx(GalamaReview, { request, close }, request.id) : null,
    ],
  });
}

function GalamaReview({ request, close }) {
  const unavailable = '暂时无法载入 ZCode 的确认选项。请收起后重试，或查看原任务。';
  const Scope = hk;
  const dialog = Q.useRef(null);
  Q.useLayoutEffect(() => {
    dialog.current?.focus({ preventScroll: true });
  }, []);
  const context = Q.useMemo(
    () => ({ workspacePath: request.workspacePath, workspaceIdentity: request.workspaceIdentity }),
    [request],
  );
  const Boundary = Q.useMemo(
    () =>
      class extends Q.Component {
        state = { failed: false };
        static getDerivedStateFromError() {
          return { failed: true };
        }
        render() {
          return this.state.failed ? unavailable : this.props.children;
        }
      },
    [],
  );
  return $.jsx('div', {
    'data-galama-review': 'true',
    style: {
      position: 'absolute',
      inset: 0,
      zIndex: 45,
      background: 'rgba(0,0,0,.18)',
      display: 'flex',
      alignItems: 'flex-end',
      justifyContent: 'center',
      padding: 12,
    },
    children: $.jsxs('section', {
      ref: dialog,
      role: 'dialog',
      tabIndex: -1,
      onKeyDown: e => {
        if (e.key === 'Escape' && e.target === e.currentTarget && !e.defaultPrevented) {
          e.stopPropagation();
          close();
        }
      },
      'aria-label': '处理原任务请求',
      className: 'bg-background text-foreground border-border border shadow-lg',
      style: { width: 'min(100%,720px)', maxHeight: '96%', overflowY: 'auto', padding: 14, borderRadius: 18 },
      children: [
        $.jsxs('header', {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            justifyContent: 'space-between',
            marginBottom: 9,
          },
          children: [
            $.jsx('strong', { className: 'truncate', children: request.title }),
            $.jsx(X, { variant: 'ghost', size: 'sm', onClick: close, children: '暂不处理' }),
          ],
        }),
        $.jsx(Boundary, {
          children: $.jsx(Scope, {
            scope: context,
            sessionId: request.sessionId,
            unavailableFallback: unavailable,
            children: $.jsx(GalamaInteraction, { request, close, unavailable }),
          }),
        }),
      ],
    }),
  });
}

function GalamaInteraction({ request, close, unavailable }) {
  const { layer } = mk();
  const { sessionId, workspacePath, workspaceIdentity } = request;
  const namespace = wh();
  const [lease, setLease] = Q.useState(null);
  Q.useEffect(() => {
    const active = layer.acquire(sessionId);
    setLease(active);
    return () => active.release();
  }, [layer, sessionId]);
  const { snapshot, status } = ZD(lease);
  const live = status === 'live' && snapshot?.sessionId === sessionId && !snapshot.remoteSessionId;
  const found = live && galamaPending(snapshot, request.command);
  const first = found?.item;
  const hooks = request.type === 'workspaceHookReview';
  const exact =
    found?.turnId === request.turn &&
    first?.interactionId === request.id &&
    first.kind === request.type &&
    first.anchorRowId === request.anchor &&
    (!hooks || first.payload.workspaceIdentity === EU(workspacePath, workspaceIdentity));
  const deadline = hooks && exact && first.payload.deadlineAt;
  const [slow, setSlow] = Q.useState(false);
  Q.useEffect(() => {
    if (live && !exact) {
      close();
      return;
    }
    if (live && !deadline) return;
    const timer = window.setTimeout(
      deadline ? close : () => setSlow(true),
      deadline ? Math.max(1, deadline - Date.now()) : 12000,
    );
    return () => window.clearTimeout(timer);
  }, [live, exact, close, deadline]);
  if (!live) return status === 'error' || slow ? unavailable : '正在核对当前请求…';
  if (!exact) return null;
  const resolveRecentScope = async id => {
    if (id !== sessionId || !request.projectId) throw Error('项目已变化。');
    return jo(request.projectId, workspaceIdentity, namespace);
  };
  const native = $.jsx(HMn, {
    resolveRecentScope,
    sessionId,
    workspacePath,
    workspaceIdentity,
    provider: snapshot.config?.providerId,
    snapshot,
  });
  if (!hooks) return native;
  // HMn owns the live trust binding. Use ZCode's own workspace settings
  // controls as well. A hook can persistently run code for a project.
  return $.jsxs($.Fragment, {
    children: [
      native,
      $.jsx('strong', { children: '项目钩子可能持续执行代码。请核对项目、命令和信任范围。' }),
      $.jsx('div', { style: { overflowWrap: 'anywhere' }, children: workspacePath }),
      $.jsx(jtr, {
        workspacePath,
        workspaceIdentity,
        initialScopeKey: EU(workspacePath, workspaceIdentity),
        reviewWorkspacePath: workspacePath,
      }),
    ],
  });
}
