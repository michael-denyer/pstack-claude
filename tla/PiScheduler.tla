---- MODULE PiScheduler ----
(* The Pi wakeup and /loop scheduler: one pending wakeup, one fixed-interval
   loop and one self-paced loop per session, and the `sealed` flag that stops
   a run the user cut off from re-arming the loop.

   Source followed: plugins/pstack/pi/schedule.ts, and the session_shutdown
   handler in index.ts beside it. "schedule.ts#" cites a name in schedule.ts:
   a Scheduler member, or a tool, command or event handler that
   registerSchedule registers. tests/check-tla.test.mjs fails when a cited
   name is gone.

   One Node.js event loop runs every task to completion, so each action below
   is one task: a timer callback, a tool call, a command handler, an event
   handler. There is no lock and no program counter per thread. The state a
   thread model would keep in a pc is in `run` (the session's run) and in the
   timer tables.

   A wakeup that finds the session busy re-arms itself
   (schedule.ts#Scheduler.scheduleWakeup). It waits in `wtimer` as "armed" or
   "due" and only its own timer wakes it. The user can always type another
   command, so a wakeup that is dropped while it waits never shows as a TLC
   deadlock. It shows as a violation of the liveness property WakeupDelivered.

   Assumptions. The code does not guarantee these; the Pi host or Node does.
   A3, A4 and A9 were read against Pi 1.5.1 and 1.8.0. A9 says where each
   version falls short.
   A1  clearTimeout and clearInterval stop a timer whose delay has passed but
       whose callback has not started (Node's timer lists).
   A2  schedule_wakeup runs only while a run is active, and the active run is
       the only caller.
   A3  ctx.isIdle() is false exactly while a run is starting or active, or a
       manual compaction is in progress. Pi's AgentSession.isIdle reads the
       run-active flag, which AgentSession._startRun sets first, and
       AgentSession.isCompacting. isCompacting is also true during an automatic
       compaction, which happens only inside a run, and during a branch
       summary, which `compacting` stands for too.
   A4  Every active run ends, and Pi then clears the run and calls the
       agent_settled handler with no timer or input task between the two.
       AgentSession._emitAgentSettled does both. An agent_settled handler of
       another extension that Pi calls first, and that waits, breaks this.
   A5  Not one-shot mode: oneShot.exits(ctx) is false, so the refusal in
       schedule.ts#schedule_wakeup and the wait for the run in
       schedule.ts#/loop are not modelled.
   A6  A wakeup or loop prompt is plain text or "/loop <prompt>". A prompt
       that is itself "/loop stop" or "/loop 5m ..." is not modelled.
   A7  No scheduler call follows session_shutdown.
   A8  Strong fairness, for WakeupDelivered only: the session is idle at some
       expiry of the wakeup's timer, and the callback then runs before a new
       run starts. In real time: the session stays idle for IDLE_RETRY_MS.
       Weak fairness is not enough. The mutation "only weak fairness" in
       PiScheduler.mutations gives the starvation trace.
   A9  agent_settled follows every agent_start, aborted or failed, so the
       extension's `running` flag is TRUE exactly while run = "active". No
       schedule_wakeup call precedes agent_start: pi-agent-core's runAgentLoop
       emits it before any model call.
       AgentSession._startRun is the only way into a run. It sets the
       run-active flag and then awaits _prepareRun, which can compact the
       session and runs the before_agent_start hooks, all before agent_start.
       An agent_start handler of another extension that Pi calls first, and
       that waits, makes the window longer. The window is run = "starting":
       isIdle() is false and `running` is FALSE. A start that fails in
       _prepareRun emits neither event (StartFails). The finally of a run that
       started calls _emitAgentSettled.
       On 1.5.1, A3, A4 and A9 all fail when two prompts reach an idle session
       in one tick: the second prompt fails, and its finally settles the
       session while the first run is still active. Pi 1.8.0 fixed that (issue
       12186 in earendil-works/pi).
   A10 ctx.waitForIdle() resolves when the session is next idle, and the
       callback that schedule.ts#Scheduler.seal gives it runs before any later
       task. Pi's interactive, rpc and print modes all bind
       AgentSession.waitForIdle. An SDK host that binds no command actions gets
       one that resolves at once. On such a host a seal set before agent_start
       ends at once, and the run being started can re-arm the loop.
       Tree navigation breaks this too. It reads busy like a compaction, but
       Pi clears that before it awaits other extensions' session_tree
       handlers, and resolves ctx.waitForIdle() after them. A due wakeup
       delivered in between clears the seal itself (DeliverFire). Any other
       run that starts in between, after a /loop typed during the navigation,
       is refused its schedule_wakeup calls until it settles.
   A11 No run starts during a manual compaction. Pi does start one there for a
       message sent with triggerTurn, such as the notice of a pstack agent that
       ends. When /loop was also typed in that compaction, that run's
       schedule_wakeup calls are refused until it settles.
   A12 schedule.ts#/loop can tell that Pi is preparing a prompt, and sees at
       once when the prompt ends without a run. Pi's
       AgentSession.navigateTree refuses in that state, and the command calls
       it with an entry that does not exist. Read and run on Pi 1.5.1, 1.8.0
       and 1.10.0. An SDK host that binds no command actions never refuses, so
       there a run in preparation can still re-arm a loop that /loop stop
       ended. The code looks only every PREPARING_POLL_MS. A prompt that
       reaches Pi before an input hook keeps the one before it, or within that
       time after, is refused its schedule_wakeup calls until its run settles.
   A13 Pi prepares a prompt only while no run or manual compaction is in
       progress. Pi does prepare one then, and can still be at it when the
       run settles or the compaction ends. The code looks for that and keeps
       the seal: schedule.ts#Scheduler.settled after a run, and the wait that
       schedule.ts#Scheduler.seal began after a compaction. It cannot tell
       whether the prompt came before the /loop, so one sent after it can be
       refused its schedule_wakeup calls too. tests/pi/runtime.test.mjs runs
       both cases on real Pi.

   Three constants switch on host behaviour. With all three FALSE every
   property holds.
   CompactCmd  the user can run /loop while a manual compaction is in
               progress (Pi's InteractiveMode.setupEditorSubmitHandler runs
               an extension command at once then).
   StartGap    a prompt sent to an idle session starts its run in a later
               task, so isIdle() stays true in between. Pi's
               AgentSession.prompt awaits input hooks and an auth check before
               _startRun. An input hook can keep the prompt and the check
               can fail, and then no run follows. A /loop typed meanwhile
               counts the session as busy (A12).
               AgentSession.sendCustomMessage, which carries what the agent's
               own wakeups send, calls _startRun at once. The model does not
               tell them apart and gives both the gap.
   StartRace   another run can start while a /loop start waits in the slot:
               the user types a prompt, or an interval tick lands, before the
               wakeup's next retry. *)
EXTENDS Naturals, FiniteSets

CONSTANTS MaxWakeups, MaxLoops, CompactCmd, StartGap, StartRace

None == 0
W == 1..MaxWakeups   \* one id per scheduleWakeup call, which is one deliver closure
L == 1..MaxLoops     \* one id per startLoop call

VARIABLES
  slot, loop, selfPaced, sealed,   \* schedule.ts#Scheduler.wakeup, schedule.ts#Scheduler.loop,
                                   \* schedule.ts#Scheduler.selfPaced, schedule.ts#Scheduler.sealed
  running,                         \* schedule.ts#Scheduler.running: Pi has emitted agent_start for the run
  wtimer, ltimer,                  \* Node's timers: "off", "armed", or "due" (delay passed, callback not yet run)
  run, compacting, down,           \* the Pi session
  startedBy,                       \* the wakeup whose prompt started the current run, else None
  nextW, nextL, wby, wkind,        \* next free id; who scheduled each wakeup ("cmd": /loop during a run or before it,
                                   \* "compact": /loop during a compaction) and what its prompt is
  fired, cancelled,                \* history: wakeups delivered; wakeups cancelled or replaced
  cut,                             \* history: the user ran /loop while the current run was in transit, starting or active
  quiet,                           \* history: the last /loop was "stop" and no run was in flight
  refusedFresh, startStolen        \* history: a run that was not cut was refused; a run cancelled a /loop start

slotVars == <<slot, wtimer, nextW, wby, wkind, cancelled>>
loopVars == <<loop, ltimer, nextL>>
session == <<run, compacting, down, startedBy>>
history == <<fired, cut, quiet, refusedFresh, startStolen>>
vars == <<slotVars, loopVars, selfPaced, sealed, running, session, history>>

Init == /\ slot = None /\ loop = None /\ selfPaced = FALSE /\ sealed = FALSE /\ running = FALSE
        /\ wtimer = [w \in W |-> "off"] /\ ltimer = [l \in L |-> "off"]
        /\ run = "none" /\ compacting = FALSE /\ down = FALSE /\ startedBy = None
        /\ nextW = 1 /\ nextL = 1
        /\ wby = [w \in W |-> "tool"] /\ wkind = [w \in W |-> "plain"]
        /\ fired = {} /\ cancelled = {}
        /\ cut = FALSE /\ quiet = FALSE /\ refusedFresh = FALSE /\ startStolen = FALSE

InFlight == run \in {"starting", "active"}             \* Pi's run-active flag
Idle == ~InFlight /\ ~compacting                       \* ctx.isIdle(), which is TRUE for a prompt in transit
Started == IF StartGap THEN "transit" ELSE "starting"  \* the run state after a prompt on an idle session
Pending == IF slot = None THEN {} ELSE {slot}
StartPending == slot # None /\ wby[slot] # "tool"      \* a /loop start waits in the slot
LiveW == {w \in W : wtimer[w] # "off"}
LiveL == {l \in L : ltimer[l] # "off"}

\* clearTimeout in schedule.ts#Scheduler.cancelWakeup, clearInterval in schedule.ts#Scheduler.stopLoop.
Cleared == [w \in W |-> IF w = slot THEN "off" ELSE wtimer[w]]
StoppedLoop == [l \in L |-> IF l = loop THEN "off" ELSE ltimer[l]]

\* schedule.ts#Scheduler.cancelWakeup.
Cancel == /\ wtimer' = Cleared /\ slot' = None
          /\ cancelled' = cancelled \cup Pending
          /\ UNCHANGED <<nextW, wby, wkind>>

\* schedule.ts#Scheduler.scheduleWakeup: cancel, arm a new timer, keep its handle.
Arm(by, kind) ==
  /\ nextW <= MaxWakeups
  /\ wtimer' = [Cleared EXCEPT ![nextW] = "armed"]
  /\ slot' = nextW /\ nextW' = nextW + 1
  /\ wby' = [wby EXCEPT ![nextW] = by] /\ wkind' = [wkind EXCEPT ![nextW] = kind]
  /\ cancelled' = cancelled \cup Pending

\* schedule.ts#Scheduler.stopLoop, and schedule.ts#Scheduler.startLoop after it.
StopLoop == ltimer' = StoppedLoop /\ loop' = None /\ UNCHANGED nextL
StartLoop == /\ nextL <= MaxLoops
             /\ ltimer' = [StoppedLoop EXCEPT ![nextL] = "armed"]
             /\ loop' = nextL /\ nextL' = nextL + 1

\* /loop, a due wakeup or a loop tick sends a prompt to an idle session. With no
\* gap Pi starts the run at once.
Fire(by) == run' = Started /\ startedBy' = by /\ UNCHANGED running

\* The session turns idle with no agent_settled: a prompt in transit or a start
\* led to no run, or a compaction ended. The wait that schedule.ts#Scheduler.seal
\* began resolves, which clears a seal set before agent_start. `running` has not
\* changed since then.
IdleUnseals == sealed' = (sealed /\ running)

\* The user types /loop stop, /loop <interval> <prompt> ("fixed") or
\* /loop <prompt> ("dynamic"): schedule.ts#/loop. Each one calls
\* schedule.ts#Scheduler.stopAll first. On a busy session, one with a prompt in
\* transit included, it seals the slot (schedule.ts#Scheduler.seal), and the
\* first prompt waits.
Cmd(c) ==
  LET midRun == ~Idle \/ run = "transit" IN
  /\ ~down
  /\ compacting => CompactCmd
  /\ sealed' = midRun                                                  \* stopAll(busy)
  /\ selfPaced' = (c = "dynamic")                                      \* stopAll, then schedule.ts#Scheduler.startSelfPaced
  /\ IF c = "fixed" THEN StartLoop ELSE StopLoop                       \* stopAll, then startLoop
  /\ IF c # "stop" /\ midRun THEN Arm(IF compacting THEN "compact" ELSE "cmd", "plain") ELSE Cancel  \* stopAll, then scheduleWakeup
  /\ IF c # "stop" /\ ~midRun THEN Fire(None) ELSE UNCHANGED <<run, running, startedBy>>
  /\ cut' = (cut \/ run # "none")
  /\ quiet' = (c = "stop" /\ run = "none")
  /\ UNCHANGED <<compacting, down, fired, refusedFresh, startStolen>>

\* The active run calls schedule.ts#schedule_wakeup with a delay and a prompt.
ToolSchedule(kind) ==
  LET refused == sealed IN
  /\ run = "active" /\ ~down
  /\ IF refused
       THEN /\ refusedFresh' = (refusedFresh \/ ~cut)
            /\ UNCHANGED <<slotVars, startStolen>>
       ELSE /\ Arm("tool", kind)
            /\ startStolen' = (startStolen \/ StartPending)
            /\ UNCHANGED refusedFresh
  /\ UNCHANGED <<loopVars, selfPaced, sealed, running, session, fired, cut, quiet>>

\* The active run calls schedule.ts#schedule_wakeup with stop: true.
ToolStop ==
  LET guarded == sealed IN
  /\ run = "active" /\ ~down
  /\ IF guarded
       THEN /\ refusedFresh' = (refusedFresh \/ (~cut /\ slot # None))
            /\ UNCHANGED <<slotVars, startStolen>>
       ELSE /\ Cancel
            /\ startStolen' = (startStolen \/ StartPending)
            /\ UNCHANGED refusedFresh
  /\ UNCHANGED <<loopVars, selfPaced, sealed, running, session, fired, cut, quiet>>

\* Node: the wakeup timer's delay passes and its callback is queued.
Expire(w) ==
  /\ ~down /\ wtimer[w] = "armed"
  /\ wtimer' = [wtimer EXCEPT ![w] = "due"]
  /\ UNCHANGED <<slot, nextW, wby, wkind, cancelled, loopVars, selfPaced, sealed, running, session, history>>

\* A due wakeup on a busy session, or on one whose prompt in transit /loop cut
\* off: schedule.ts#Scheduler.scheduleWakeup re-arms it and keeps the new handle.
Retry(w) ==
  /\ ~down /\ wtimer[w] = "due" /\ (~Idle \/ sealed)
  /\ wtimer' = [wtimer EXCEPT ![w] = "armed"]
  /\ slot' = w
  /\ UNCHANGED <<nextW, wby, wkind, cancelled, loopVars, selfPaced, sealed, running, session, history>>

\* A due wakeup on an idle session: schedule.ts#Scheduler.scheduleWakeup clears the
\* handle and the seal, then delivers. Here an idle session is sealed only when /loop
\* cut off a prompt in transit, and the wakeup then waits. A10 names the other case,
\* where the code clears the seal. A "/loop <prompt>" prompt is the self-paced re-arm:
\* schedule.ts#schedule_wakeup made its delivery run the schedule.ts#/loop code, in
\* the same task. It passes that code no `busy`, so it seals nothing.
DeliverFire(w) ==
  /\ ~down /\ wtimer[w] = "due" /\ Idle
  /\ ~sealed
  /\ wtimer' = [wtimer EXCEPT ![w] = "off"]
  /\ slot' = None
  /\ fired' = fired \cup {w}
  /\ Fire(w)
  /\ IF wkind[w] = "loop" THEN selfPaced' = TRUE /\ StopLoop
                          ELSE UNCHANGED <<selfPaced, loopVars>>
  /\ quiet' = FALSE /\ sealed' = FALSE
  /\ UNCHANGED <<nextW, wby, wkind, cancelled, compacting, down, cut, refusedFresh, startStolen>>

\* Node: the interval's delay passes; then its callback, set in
\* schedule.ts#Scheduler.startLoop, which fires on an idle session and drops the
\* tick on a busy one.
LExpire(l) ==
  /\ ~down /\ ltimer[l] = "armed"
  /\ ltimer' = [ltimer EXCEPT ![l] = "due"]
  /\ UNCHANGED <<loop, nextL, slotVars, selfPaced, sealed, running, session, history>>

TickFire(l) ==
  /\ ~down /\ ltimer[l] = "due" /\ Idle
  /\ StartRace \/ ~StartPending
  /\ ltimer' = [ltimer EXCEPT ![l] = "armed"]
  /\ Fire(None)
  /\ quiet' = FALSE
  /\ UNCHANGED <<loop, nextL, slotVars, selfPaced, sealed, compacting, down, fired, cut, refusedFresh, startStolen>>

TickDrop(l) ==
  /\ ~down /\ ltimer[l] = "due" /\ ~Idle
  /\ ltimer' = [ltimer EXCEPT ![l] = "armed"]
  /\ UNCHANGED <<loop, nextL, slotVars, selfPaced, sealed, running, session, history>>

\* The user types a prompt on an idle session.
UserPrompt ==
  /\ ~down /\ run = "none" /\ ~compacting
  /\ StartRace \/ ~StartPending
  /\ Fire(None)
  /\ quiet' = FALSE
  /\ UNCHANGED <<slotVars, loopVars, selfPaced, sealed, compacting, down, fired, cut, refusedFresh, startStolen>>

\* With StartGap: Pi starts the run of the prompt in transit.
RunStart ==
  /\ ~down /\ run = "transit"
  /\ run' = "starting"
  /\ UNCHANGED <<slotVars, loopVars, selfPaced, sealed, running, compacting, down, startedBy, history>>

\* With StartGap: an input hook keeps the prompt in transit, or the sign-in
\* check fails, and no run follows.
PromptDropped ==
  /\ ~down /\ run = "transit"
  /\ run' = "none" /\ startedBy' = None
  /\ IdleUnseals
  /\ cut' = FALSE
  /\ UNCHANGED <<slotVars, loopVars, selfPaced, running, compacting, down, fired, quiet, refusedFresh, startStolen>>

\* The started run is prepared and Pi emits schedule.ts#agent_start.
AgentStart ==
  /\ ~down /\ run = "starting"
  /\ run' = "active"
  /\ running' = TRUE
  /\ UNCHANGED <<slotVars, loopVars, selfPaced, sealed, compacting, down, startedBy, history>>

\* Preparing the run fails, and Pi emits neither event.
StartFails ==
  /\ ~down /\ run = "starting"
  /\ run' = "none" /\ startedBy' = None
  /\ IdleUnseals
  /\ cut' = FALSE
  /\ UNCHANGED <<slotVars, loopVars, selfPaced, running, compacting, down, fired, quiet, refusedFresh, startStolen>>

\* The run settles and Pi emits schedule.ts#agent_settled.
RunSettle ==
  /\ ~down /\ run = "active"
  /\ run' = "none" /\ startedBy' = None
  /\ running' = FALSE
  /\ sealed' = FALSE
  /\ cut' = FALSE
  /\ UNCHANGED <<slotVars, loopVars, selfPaced, compacting, down, fired, quiet, refusedFresh, startStolen>>

\* Manual compaction. Pi aborts the run first, so none is in flight.
CompactStart ==
  /\ ~down /\ run = "none" /\ ~compacting
  /\ compacting' = TRUE
  /\ UNCHANGED <<slotVars, loopVars, selfPaced, sealed, running, run, down, startedBy, history>>

CompactEnd ==
  /\ ~down /\ compacting
  /\ compacting' = FALSE
  /\ IdleUnseals
  /\ UNCHANGED <<slotVars, loopVars, selfPaced, running, run, down, startedBy, history>>

\* session_shutdown, handled in index.ts: schedule.ts#Scheduler.stopAll with no `busy`.
Shutdown ==
  /\ ~down
  /\ down' = TRUE
  /\ Cancel /\ StopLoop
  /\ selfPaced' = FALSE
  /\ UNCHANGED <<sealed, running, run, compacting, startedBy, history>>

\* Stutter after shutdown so that the end is not reported as a deadlock.
Done == down /\ UNCHANGED vars

Next == \/ \E c \in {"stop", "fixed", "dynamic"} : Cmd(c)
        \/ \E k \in {"plain", "loop"} : ToolSchedule(k)
        \/ ToolStop
        \/ \E w \in W : Expire(w) \/ Retry(w) \/ DeliverFire(w)
        \/ \E l \in L : LExpire(l) \/ TickFire(l) \/ TickDrop(l)
        \/ UserPrompt \/ RunStart \/ PromptDropped \/ AgentStart \/ StartFails \/ RunSettle
        \/ CompactStart \/ CompactEnd \/ Shutdown \/ Done

\* Runs start and end and compaction ends. No fairness on anything the user or
\* the agent chooses to do. The two strong conjuncts are assumption A8.
Fairness == /\ WF_vars(RunStart) /\ WF_vars(AgentStart) /\ WF_vars(RunSettle) /\ WF_vars(CompactEnd)
            /\ \A w \in W : /\ WF_vars(Retry(w))
                            /\ SF_vars(Idle /\ Expire(w))
                            /\ SF_vars(DeliverFire(w))

Spec == Init /\ [][Next]_vars /\ Fairness

TypeOK ==
  /\ slot \in W \cup {None} /\ loop \in L \cup {None}
  /\ selfPaced \in BOOLEAN /\ sealed \in BOOLEAN /\ running \in BOOLEAN
  /\ wtimer \in [W -> {"off", "armed", "due"}] /\ ltimer \in [L -> {"off", "armed", "due"}]
  /\ run \in {"none", "transit", "starting", "active"} /\ (run = "transit" => StartGap)
  /\ running = (run = "active")                                        \* A9
  /\ compacting \in BOOLEAN /\ down \in BOOLEAN
  /\ startedBy \in W \cup {None} /\ (run = "none" => startedBy = None)
  /\ nextW \in 1..(MaxWakeups + 1) /\ nextL \in 1..(MaxLoops + 1)
  /\ wby \in [W -> {"tool", "cmd", "compact"}] /\ wkind \in [W -> {"plain", "loop"}]
  /\ fired \subseteq W /\ cancelled \subseteq W
  /\ cut \in BOOLEAN /\ quiet \in BOOLEAN
  /\ refusedFresh \in BOOLEAN /\ startStolen \in BOOLEAN

\* (1) At most one wakeup timer is alive.
OneWakeup == Cardinality(LiveW) <= 1
\* Ownership: a timer is alive exactly when the Scheduler field holds its handle.
TimersOwned == LiveW = Pending /\ LiveL = (IF loop = None THEN {} ELSE {loop})
\* (2) A wakeup that was cancelled or replaced never delivers its prompt.
NoCancelledDelivery == fired \cap cancelled = {}
\* (3) A run the user cut off with /loop never has a wakeup of its own pending.
NoRearmByCutRun == cut => (slot = None \/ wby[slot] = "cmd")
\* (3) sealed is set only against a run or a prompt in transit that /loop cut off, or during a compaction...
SealedOnlyAgainstCutRun == sealed => (compacting \/ (run # "none" /\ cut))
\* ...so a run that started after the /loop command is never refused.
FreshRunNotRefused == ~refusedFresh
\* The /loop start that waits in the slot is cancelled only by /loop or shutdown, never by a run.
StartSurvivesRuns == ~startStolen
\* The fixed loop and the self-paced loop are never both live.
OneLoopKind == ~(loop # None /\ selfPaced)
\* (5), terminal state: after /loop stop with no run in flight, and after
\* shutdown, no timer is pending and no loop is live.
Terminal == slot = None /\ loop = None /\ ~selfPaced /\ LiveW = {} /\ LiveL = {}
StoppedIsTerminal == (quiet \/ down) => Terminal
\* (4) The wakeup path delivers only to an idle session.
IdleDelivery == [][fired' # fired => Idle]_vars
\* (5) After /loop stop with no run in flight, nothing fires again.
Fires == fired' # fired \/ \E l \in L : TickFire(l)
NothingFiresAfterStop == [][quiet => ~Fires]_vars
\* (6) A pending wakeup is delivered unless it is cancelled or replaced.
WakeupDelivered == \A w \in W : (wtimer[w] # "off") ~> (w \in fired \/ w \in cancelled)

\* Reachable states the properties depend on (reach lines in PiScheduler.matrix).
ParkedWakeup == \E w \in W : wtimer[w] = "due" /\ ~Idle            \* a due wakeup waits for idle
DueWhileIdle == \E w \in W : wtimer[w] = "due" /\ Idle             \* a stop can land before the callback
TickWhileBusy == \E l \in L : ltimer[l] = "due" /\ ~Idle           \* a tick about to be dropped
StartBehindCutRun == sealed /\ cut /\ StartPending                 \* a /loop start waits behind the run it cut
SealedBeforeAgentStart == run = "starting" /\ sealed               \* /loop cut a run off before its agent_start
SealedInTransit == run = "transit" /\ sealed /\ slot = None        \* /loop stop cut a prompt off before its run began
StartWaitsForTransit == run = "transit" /\ StartPending /\ wtimer[slot] = "due"  \* a due /loop start waits for that prompt
SealedCompaction == compacting /\ sealed                           \* /loop sealed the slot with no run in flight
LoopAndWakeup == loop # None /\ slot # None                        \* the interval and a wakeup both alive
SelfPacedRearm == selfPaced /\ slot # None /\ wkind[slot] = "loop" \* the self-paced loop's own re-arm pending
StoppedAfterDelivery == quiet /\ fired # {}                        \* /loop stop on an idle session that had fired
ShutdownCancelled == down /\ cancelled # {}                        \* shutdown cancelled a pending wakeup
AllDelivered == W # {} /\ fired = W                                \* every wakeup the bound allows was delivered
\* What a host behaviour allows, on the host that has it.
\* CompactCmd: a self-paced loop started during a compaction is in its first
\* iteration and that run's own re-arm is pending.
CompactionLoopRearmed == SelfPacedRearm /\ startedBy # None /\ wby[startedBy] = "compact"
====
