/** The session providers the fixer works with. */

export const FIXERS = {
  // Settings
  title: "Where fixes run",
  none: "No session provider yet. Connect one below, or set KAIDO_FIXER_MCP_URL and KAIDO_FIXER_MCP_TOKEN on the server and restart Kaido.",
  choice: "Which one a new run gets",
  choices: {
    automatic: {
      name: "Automatic",
      hint: "Kaido takes the one with the most usage left that suits the run.",
    },
    order: {
      name: "My order",
      hint: "The first one until it reaches its maximum, then the next. Once its usage resets, new runs go back to it.",
    },
  },
  up: (name: string) => `Move ${name} up`,
  down: (name: string) => `Move ${name} down`,
  off: "Off",
  limited: "Usage limit reached",
  used: (percent: number, budget: boolean) =>
    `${percent}% of its ${budget ? "budget" : "usage limit"} is used.`,
  noUsage: (used: boolean) =>
    `It does not show how much usage is left${used ? "" : ", so it gets no work until you allow that below"}.`,
  cutOff: {
    title: "Its sessions cannot reach Kaido",
    what: (environment: string | null) =>
      `The last sessions in ${environment ? `the environment ${environment}` : "its default environment"} did not get their key. New ones ask Kaido in their messages instead. That works, but each answer takes a few minutes.`,
    fix: (host: string) =>
      `Allow ${host}, also for POST, in the network settings of that environment at the provider.`,
    codex:
      "For Codex cloud: in ChatGPT, open Settings > Codex Cloud > Environments, then Edit in the environment’s … menu. Add it under Network access > Additional allowed domains, and choose Republish.",
    own: "If the default environment has no such setting, make one of your own and enter it in the repository’s fix setup.",
    tries: "One session a day tries again by itself.",
    nextTries: "The next session tries again.",
    button: "I allowed it, try again",
  },
  environment: {
    title: "Have an environment made that reaches Kaido",
    what: (host: string) =>
      `The provider makes one environment whose sessions may also reach ${host}. No other host is added to those it always allows, such as package registries.`,
    repos: "New sessions for these repositories then start in it:",
    replaces: (environment: string | null) =>
      environment ? `instead of ${environment}` : "instead of the default",
    setup: "What is set up in the environment they have now is not copied.",
    later: (count: number) =>
      `${count} more ${count === 1 ? "repository needs" : "repositories need"} another one. You can approve that after this.`,
    button: (host: string) => `Allow ${host} and make it`,
    making: "Making it. This can take two minutes…",
    made: (environment: string, repos: number) =>
      `New sessions of ${repos === 1 ? "one repository" : `${repos} repositories`} start in ${environment}.`,
    said: (note: string) => `The provider says: ${note}`,
    changed:
      "What this would change is different by now. Load the page again and look at it once more.",
    noAnswer:
      "The provider did not say whether it made the environment. Press the button again: it goes on with the same one.",
    sameAgain: (environment: string) =>
      `They have the environment made for this already (${environment}), and its sessions still do not reach Kaido. Look at its network settings at the provider.`,
  },
  use: "Use it for new runs",
  private: "It may get private repositories",
  privateHint: "And confidential issues.",
  uncapped: "Use it without a limit",
  uncappedHint:
    "It shows none, so Kaido cannot stop before it costs more than you want.",
  max: "Use at most",
  maxHint:
    "Of its usage limit. From there on no session starts here until the limit resets.",
  disconnect: "Disconnect",
  disconnectConfirm: (name: string) => `Disconnect ${name}?`,
  connectTitle: "Connect another provider",
  connectHint:
    "Any server that speaks the Agent Sessions protocol. It gets no private repositories until you allow it.",
  url: "Address",
  token: "Token",
  connect: "Connect",
  connecting: "Connecting…",
  proposedTitle: "Proposed providers",
  proposedHint:
    "Each gets nothing until you connect it. Its token goes to this address, so connect only one you know.",
  proposedBy: (name: string, agent: boolean) =>
    `Proposed by ${agent ? `an agent of ${name}` : name}`,
  reconnects: "It is connected, but does not answer. This replaces its token.",
  lastTry: (why: string) => `The last try failed. ${why}`,
  discard: "Discard",
  staged: "While this is off, it is connected but gets no work.",

  // The page an agent's link opens
  request: {
    title: "Connect a session provider",
    over: "This request is not there any more: it was connected or discarded.",
    connected: (name: string) =>
      `${name} is connected. You can go back to your assistant.`,
    discarded: "Discarded. Nothing was sent to this address.",
    settings: "Open the fixer settings",
  },

  install: "Set up on the server",
  unnamed: "Connected provider",

  // Why nothing starts
  notConfigured: "The fixer is not configured.",
  gone: "The provider this session ran on is no longer connected.",
  unreadable:
    "The token of this provider cannot be read any more. Connect it again.",
  allOff: "Every session provider is turned off.",
  noPrivate:
    "It needs a provider that may get private repositories, and none in use may.",
  onlyWaiting:
    "The providers that may take this one have reached their usage limit. It starts when one has usage again.",
  signedOut: "The fixer is not signed in to its provider.",
  noLimit:
    "The providers in use do not show how much usage is left, and may not be used without that.",
  pushUnknown:
    "The session ended, but its provider cannot tell whether it pushed anything. Look for its branch before you start another one.",
  mayStillRun:
    "A session may have started and could not be stopped. Archive it at the provider, then retry.",

  // Connecting and changing them
  notThere: "That provider is not connected.",
  badUrl:
    "Enter the server’s https address. http is only for a host in your own network.",
  alreadyInstall: "That provider is already set up on the server.",
  problems: {
    unreachable:
      "Kaido could not reach a server at this address. Check that it runs, and that the machine Kaido runs on can find and reach it: a name or address of another private network needs a route from there.",
    token_refused: "The server answered, but did not take the token.",
    not_a_provider:
      "Something answered at this address, but not as an Agent Sessions server. Check the path: it often ends in /mcp.",
  },
  noProposal: "That proposal is not there any more.",
  manyProposals:
    "Ten proposals wait already. Connect or discard some of them first.",
  wholeOrder: "Give every provider once.",
  installStays:
    "This one is set up on the server and can only be turned off here.",
  inUse: (runs: number) =>
    `${runs === 1 ? "One run still has its session" : `${runs} runs still have their sessions`} there. Turn it off now, and disconnect it when they are over.`,

  // Which one a run got, and why
  ranOnLabel: "Ran on",
  why: {
    only: "It is the only provider in use.",
    order: "It is the first in your order.",
    next: "It is the next in your order that could take it.",
    left: (percent: number) => `It has the most usage left (${percent}%).`,
    budget: (percent: number) =>
      `No plan has usage left. Its budget has the most left (${percent}%).`,
    rest: "No other provider that can take it shows usage left.",
    private: "It may get private repositories.",
    failed: (names: string[]) => `${names.join(", ")} did not start it.`,
    empty: (names: string[]) =>
      `${names.join(", ")} ended its sessions without a result.`,
    named: "It was chosen for this try.",
  },
  ranOn: (name: string, model: string | null) =>
    model ? `${name}, ${model}` : name,
  /** `counts`: how many sessions each provider ended with nothing. */
  endedEmpty: (counts: { name: string; count: number }[]) =>
    `${counts
      .map(
        ({ name, count }) =>
          `${name} ended ${count} session${count === 1 ? "" : "s"}`,
      )
      .join(" and ")} without a result.`,
  lastSaid: (said: string) => `The last one said: “${said}”`,
  goesElsewhere: "Going on at another provider",
  turnUnsure: "The provider cannot tell whether the session still works",
  turnFound: "The provider can tell again how the session is",
  turnLost: "The provider lost track of the session.",
  tryAt: "Choose provider",
  tryAtTitle: "Try again at which provider?",
  notNow: (name: string) => `${name} cannot take a session now.`,
  notPrivate: (name: string) =>
    `${name} may not get private repositories or confidential issues.`,
  isOff: (name: string) => `${name} is turned off.`,
  underWay:
    "A fix for this issue is under way already, so no provider can be chosen.",
  pullStays:
    "Its pull request is open, so it can only go on at the provider it ran on.",
  /** None can take it now, and nobody is asked yet. */
  noneNow: "Waiting for a session provider",
  waitsForUsage: (name: string) =>
    `${name} did not start it, waiting until another one has usage`,
  passedOver: (name: string) => `${name} did not start it, trying the next`,
}
