(function (global) {
  "use strict";
  const source = "js/ai/camera-capture.js?v=7";
  let loading = null, pending = null;

  // Preserve o gesto original: a câmera não espera o download do nosso módulo.
  function requestStream(facing) {
    const media = global.navigator.mediaDevices;
    if (!media?.getUserMedia) return null;
    try {
      return media.getUserMedia({audio:false,video:{facingMode:{ideal:facing},width:{ideal:1920},height:{ideal:1080}}})
        .then(stream => ({stream}), error => ({error}));
    } catch (error) {
      return Promise.resolve({error});
    }
  }

  function load() {
    if (global.roudyCameraCapture) return Promise.resolve(global.roudyCameraCapture);
    if (!loading) loading = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      const failed = () => { script.remove(); reject(new Error("camera_module_unavailable")); };
      script.src = source;
      script.onload = () => global.roudyCameraCapture ? resolve(global.roudyCameraCapture) : failed();
      script.onerror = failed;
      document.head.appendChild(script);
    }).catch(error => { loading = null; throw error; });
    return loading;
  }

  function discard(capture) {
    capture?.then(result => result.stream?.getTracks().forEach(track => track.stop()));
  }

  function open() {
    if (pending) return;
    if (global.roudyCameraCapture) return global.roudyCameraCapture.open();
    const attempt = pending = {capture:requestStream("environment")};
    load().then(camera => {
      if (pending !== attempt) return;
      pending = null;
      camera.open(attempt.capture);
    }, () => {
      if (pending !== attempt) return;
      pending = null;
      discard(attempt.capture);
      global.showToast?.("Não foi possível abrir a câmera. Tente novamente.");
    });
  }

  function cancelPending() {
    const attempt = pending;
    pending = null;
    discard(attempt?.capture);
  }

  function close() {
    cancelPending();
    global.roudyCameraCapture?.close();
  }

  global.addEventListener("pagehide", cancelPending);
  global.roudyCamera = Object.freeze({open,close,requestStream});
})(window);
