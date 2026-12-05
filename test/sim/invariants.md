# Sync, store and election invariants

- **PUB** A successful publication or replay exposes a contiguous writer history whose head, committed journal and retained pack agree on the sequence, digest and byte length.
- **IMPORT** A receiver advances only over the next verified sequence from its publisher, and the visible target after a completed batch reflects its winning revision.
- **ACK** An acknowledgement archives and removes only the exact staged revision included in the committed pack, even if another revision reuses its identifier during a retry.
- **DELETE** A winning delete removes its intended revision, including a put earlier in the same batch, and preserves any later local save or restore across removal attempts.
- **REC** Restarting and retrying an interrupted operation completes the same history at most once, preserves intervening writes and can finish an interrupted receipt without applying its edits twice.
- **PACK** Retiring old decryption material requires proof that every retained pack and dependency remains readable through the replacement, including packs omitted from a sparse head.
- **MARK** An applied receipt identifies the exact publisher, sequence and digest, and an observation marker retains a held edit until its verified bytes are durably staged.
- **ELECT** Only an eligible member that has completed its monotonic discovery window may elect itself.
- **VETO** A retirement refusal protects the member before its next election step and throughout its unexpired interval across a delayed reply, failed save, restart or backward wall-clock step.
- **RET** Retirement and orphan pruning apply only to the registration, holder and policy revisions whose liveness and absence of a replacement were verified at commit.
- **HOST** At most one running computer that holds the network's current key claims to host it, at any observation boundary, including during a discovery outage.
- **WAKE** After explicit revocation, a binding stays disabled until a new explicit consent, including when an earlier activity update finishes or a controller restarts.
- **LOCK** A sole surviving writer can finish a registration or policy update after the previous owner crashed during lock creation or exited on another host, while a live owner's revision remains protected.
  - Fixed case `R2-LOCK` runs the `policyOwnerWindow` schedule. Two writers share one policy and have separate local state. The holder pauses after exclusive open and before writing its owner. The competitor must wait while the holder lives and must finish after the holder dies at that same boundary.

