// The starting settings. On first run Monodesk copies this to config.js, which is yours: edit that one.
// Updates replace this file but never config.js.
// Sign-ins, pinned chats and drafts are not stored here. They stay in Windows, in %APPDATA%\Monodesk.
window.MONODESK_CONFIG = {
  // "New to-do" in the Ctrl K menu adds a card to this Notion board, in the column named below.
  // Paste the link to your to-do board (a database shown as a board). Leave it '' to hide it.
  todoBoard: '',
  todoColumn: 'Soon',

  // What "Run now" in the Inbox triage panel on Home sends to Claude.
  // If you have a Claude skill for inbox triage, name it here, e.g. 'Run my inbox triage'.
  triagePrompt: 'Triage my unread email: summarize what matters, then ask me yes or no on what to do with each one.',

  // Dispatch's speaker reads Claude's replies in an ElevenLabs voice when this has your ElevenLabs API key
  // (elevenlabs.io → Developers → API Keys; let it use Text to Speech, Voices and User). It stays on this PC:
  // the phone never sees it. Leave it '' to use the phone's own voice. Pick the voice and model in Dispatch.
  elevenLabsKey: '',
  // Optional: a voice id to start on, and the model ('eleven_flash_v2_5' = half the credits, 'eleven_multilingual_v2', 'eleven_v3').
  elevenLabsVoice: '',
  elevenLabsModel: 'eleven_flash_v2_5',
  // Dispatch lists only the voices in this ElevenLabs collection (My Voices → Collections), if it exists.
  elevenLabsCollection: 'dispatch',
  // Your private timeline (Paetra, China shipment and outreach in one view): paste its claude.ai artifact link and
  // a star-calendar tab appears after Google Calendar (Alt 7). Leave it '' and there's no tab.
  timelineUrl: '',

  // Podcasts in Dispatch (off while podcastLibrary is ''). The address of a podcast server on this PC that serves
  // /episodes, /audio/<id> and /state, e.g. 'http://127.0.0.1:8790'. Its secret is read from the environment variable
  // named in podcastSecretEnv (this process, then your Windows user environment) and never goes to the phone.
  podcastLibrary: '',
  podcastSecretEnv: 'WATCH_RELAY_SECRET',
  // "Make an episode" starts one Claude Code run (Opus, auto permission mode) in this folder, using a podcast skill.
  // Leave it '' and Dispatch can list and play episodes but not make them.
  podcastWorkDir: '',
  // Where Claude conversations are saved as text for a run to read. '' = Monodesk's own data folder (podcast-sources).
  podcastSources: '',
  // ElevenLabs voice ids listed first as "Podcast voice"; the first is the default.
  podcastVoices: [],
  // Optional: the claude executable ('' = ~/.local/bin/claude.exe), and how long a run may take before it counts as failed.
  podcastClaude: '',
  podcastMakeLimitMinutes: 120,
};
