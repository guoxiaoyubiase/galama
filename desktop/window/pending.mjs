// Shared verbatim with the trusted renderer. ZCode's native controls use
// the first form in the session. Never let a card open a neighbouring form.
export function galamaPending(state, command) {
  if (!state?.sessionId || state.remoteSessionId || !command) return;
  const rows = state.rows?.window || [];
  const headers = rows.filter(r => r.kind === 'turnHeader' && r.sourceCommandId === command);
  if (headers.length !== 1 || !headers[0].turnId || headers[0].state !== 'running') return;
  const { turnId } = headers[0];
  const list = state.pendingInteractions || [];
  const item = list.find(i => i.payload?.kind !== 'workspaceHookReview') || list[0];
  const p = item?.payload;
  if (
    !item?.interactionId ||
    !p ||
    p.kind !== item.kind ||
    !['permission', 'userInput', 'pluginInstall', 'workspaceHookReview'].includes(p.kind) ||
    list.filter(i => i.interactionId === item.interactionId).length !== 1
  )
    return;
  const anchored = item.anchorRowId != null;
  if (p.kind === 'workspaceHookReview') {
    if (
      p.remoteSessionId ||
      p.sessionId !== state.sessionId ||
      p.interactionId !== item.interactionId ||
      !p.workspaceIdentity ||
      !p.bundleDigest ||
      !p.reviewFlowId ||
      p.warningCode !== 'workspace_hooks_execute_code' ||
      !(p.deadlineAt > Date.now()) ||
      (state.workspaceHookAdmission && state.workspaceHookAdmission.bundleDigest !== p.bundleDigest)
    )
      return;
    if (!anchored) {
      const runs = state.control?.activeWorks?.filter(
        w => w.foregroundExecutionId && w.foregroundExecutionId === p.runId,
      );
      if (runs?.length !== 1 || runs[0].sourceCommandId !== command) return;
      return { item, turnId };
    }
  }
  // Some V4 forms have a nullable anchor. Link a unique tool in this
  // turn, but only the client itself can handle such a form.
  const matches = rows.filter(r =>
    anchored
      ? r.rowId === item.anchorRowId
      : p.toolCallId && r.kind === 'toolCall' && r.toolCallId === p.toolCallId,
  );
  if (matches.length !== 1 || matches[0].turnId !== turnId) return;
  return { item, turnId, row: matches[0] };
}
