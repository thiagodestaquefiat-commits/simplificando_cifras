(function (global) {
  "use strict";

  let state = null;

  function clear() {
    state = null;
  }

  function setPlaylist(playlistId, songIds, currentIndex, itemIds) {
    const orderedIds = Array.isArray(songIds) ? [...songIds] : [];
    const index = Number(currentIndex);
    if (!orderedIds.length || !Number.isInteger(index) || index < 0 || index >= orderedIds.length) {
      clear();
      return null;
    }
    state = Object.freeze({
      source: "playlist",
      playlistId,
      songIds: Object.freeze(orderedIds),
      ...(Array.isArray(itemIds) && itemIds.length === orderedIds.length ? { itemIds: Object.freeze([...itemIds]) } : {}),
      currentIndex: index
    });
    return get();
  }

  function get() {
    if (!state) return null;
    return {
      source: state.source,
      playlistId: state.playlistId,
      songIds: [...state.songIds],
      ...(state.itemIds ? { itemIds: [...state.itemIds] } : {}),
      currentIndex: state.currentIndex
    };
  }

  function move(direction) {
    if (!state) return null;
    const nextIndex = state.currentIndex + Number(direction);
    if (nextIndex < 0 || nextIndex >= state.songIds.length) return null;
    const nextSongId = state.songIds[nextIndex];
    state = Object.freeze({ ...state, currentIndex: nextIndex });
    return { songId: nextSongId, context: get() };
  }

  function select(index) {
    if (!state) return null;
    const selectedIndex = Number(index);
    if (!Number.isInteger(selectedIndex) || selectedIndex < 0 || selectedIndex >= state.songIds.length) return null;
    const songId = state.songIds[selectedIndex];
    state = Object.freeze({ ...state, currentIndex: selectedIndex });
    return { songId, context: get() };
  }

  function peek(offset) {
    if (!state) return null;
    const index = state.currentIndex + Number(offset || 0);
    if (!Number.isInteger(index) || index < 0 || index >= state.songIds.length) return null;
    return { songId: state.songIds[index], index };
  }

  function availability() {
    if (!state) return { active: false, canPrevious: false, canNext: false };
    return {
      active: true,
      canPrevious: state.currentIndex > 0,
      canNext: state.currentIndex < state.songIds.length - 1
    };
  }

  global.navigationContext = Object.freeze({ clear, setPlaylist, get, move, select, peek, availability });
})(window);
