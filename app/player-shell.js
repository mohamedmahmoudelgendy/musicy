export function mountPlayerShell() {
  const mount = document.getElementById('playerShellMount');
  const template = document.createElement('template');
  template.innerHTML = `
    <!-- Persistent Player Bar -->
    <footer class="player-bar" aria-label="Audio Player">
      <div class="player-track">
        <button type="button" class="mobile-player-open" id="mobilePlayerOpenBtn" aria-label="Open now playing" data-label="Open now playing" aria-haspopup="dialog" aria-controls="mobilePlayerDialog"></button>
        <div class="player-art" id="deckArt" aria-hidden="true">
          <div class="eq-bars" id="deckEq"><span></span><span></span><span></span><span></span></div>
        </div>
        <div class="player-meta">
          <div class="player-title-row">
            <span class="player-title" id="deckTitle" dir="auto">Choose a track to play</span>
            <span class="source-badge" id="deckSourceBadge">Idle</span>
          </div>
          <div class="player-artist" id="deckArtist" dir="auto">Search for music</div>
        </div>
        <div class="player-quick-actions">
          <button type="button" class="icon-btn deck-save-offline" id="deckSaveOfflineBtn" title="Save for offline" aria-label="Save for offline" data-label="Save for offline" data-icon="download" disabled></button>
          <button type="button" class="icon-btn" id="deckLikeBtn" title="Like current track" aria-label="Like current track"></button>
          <button type="button" class="icon-btn" id="deckAddPlaylistBtn" title="Add current track to playlist" aria-label="Add current track to playlist" data-icon="playlist-add"></button>
        </div>
      </div>

      <div class="player-controls">
        <div class="transport-row">
          <button type="button" class="icon-btn" id="playerShuffleBtn" title="Shuffle queue" aria-label="Shuffle queue" data-icon="shuffle" disabled></button>
          <button type="button" class="icon-btn" id="prevBtn" title="Previous" aria-label="Previous track" data-icon="skip-back" data-filled disabled></button>
          <button type="button" class="play-btn" id="playPauseBtn" title="Play" aria-label="Play" disabled>
            <span id="playIcon" data-icon="play" data-filled></span>
            <span id="pauseIcon" data-icon="pause" data-filled hidden></span>
          </button>
          <button type="button" class="icon-btn" id="nextBtn" title="Next" aria-label="Next track" data-icon="skip-forward" data-filled disabled></button>
          <button type="button" class="icon-btn repeat-btn" id="repeatBtn" title="Repeat: Off" aria-label="Repeat: Off" data-icon="repeat"></button>
        </div>
        <div class="seek-row">
          <span class="time-text" id="currentTimeLabel">0:00</span>
          <input type="range" id="seekSlider" class="seek-slider" min="0" max="100" step="0.1" value="0" aria-label="Seek track position" />
          <span class="time-text" id="durationLabel">0:00</span>
        </div>
      </div>

      <div class="player-extras">
        <button type="button" class="icon-btn desktop-queue-toggle" id="toggleQueueBtn" aria-controls="queueSidebar" aria-expanded="true" title="Toggle queue panel" aria-label="Toggle queue panel" data-icon="queue"></button>
        <button type="button" class="icon-btn" id="muteBtn" title="Mute / Unmute" aria-label="Toggle mute" data-label="Toggle mute" data-tooltip="Toggle mute">
          <span id="volIconHigh" data-icon="volume-on"></span>
          <span id="volIconMute" data-icon="volume-off" hidden></span>
        </button>
        <button type="button" class="icon-btn volume-step" id="volumeDownBtn" aria-label="Volume down" data-label="Volume down">−</button>
        <input type="range" id="volumeSlider" dir="ltr" data-label="Volume" class="volume-slider" min="0" max="1" step="0.01" value="0.85" aria-label="Volume" />
        <button type="button" class="icon-btn volume-step" id="volumeUpBtn" aria-label="Volume up" data-label="Volume up">+</button>
        <button type="button" class="icon-btn" id="fullscreenBtn" title="Enter full screen" aria-label="Enter full screen" data-icon="maximize" hidden></button>
      </div>
      <progress class="mobile-player-progress" id="mobilePlayerProgress" max="1" value="0" aria-hidden="true"></progress>
    </footer>

    <dialog class="mobile-player-dialog" id="mobilePlayerDialog" aria-labelledby="mobilePlayerHeading">
      <div class="mobile-player-content" id="mobilePlayerContent">
        <header class="mobile-player-header">
          <button type="button" class="icon-btn" id="mobilePlayerCloseBtn" aria-label="Close now playing" data-label="Close now playing" autofocus><span class="player-close-chevron" aria-hidden="true"></span></button>
          <h2 id="mobilePlayerHeading" data-message="Now playing">Now playing</h2>
          <button type="button" class="icon-btn" id="mobilePlayerQueueBtn" data-icon="queue" aria-label="Open queue" title="Open queue" data-label="Open queue" data-tooltip="Open queue"></button>
        </header>
        <button type="button" class="mobile-up-next" id="mobileUpNext" aria-labelledby="mobileUpNextHeading mobileUpNextTrack">
          <strong id="mobileUpNextHeading" data-message="Up next">Up next</strong>
          <span class="mobile-library-row" id="mobileUpNextTrack"></span>
        </button>
      </div>
    </dialog>

    <!-- Mobile Bottom Navigation -->
    <nav class="mobile-nav" aria-label="Mobile navigation" data-label="Mobile navigation">
      <button type="button" class="mobile-nav-btn active" data-nav="home" id="mobNavHome" aria-current="page">
        <span data-icon="home"></span><span data-message="Home">Home</span>
      </button>
      <button type="button" class="mobile-nav-btn" data-nav="search" id="mobNavSearch">
        <span data-icon="search"></span><span data-message="Search">Search</span>
      </button>
      <button type="button" class="mobile-nav-btn" data-nav="library" id="mobNavLibrary">
        <span data-icon="library"></span><span data-message="Library">Library</span>
      </button>
      <button type="button" class="mobile-nav-btn" data-nav="queue" id="mobNavQueue">
        <span data-icon="queue"></span><span data-message="Queue">Queue</span>
      </button>
    </nav>
  `;
  mount.replaceWith(template.content);
}
