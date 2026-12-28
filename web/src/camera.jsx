import React, { useEffect, useRef } from "react";
import jsQR from "jsqr";
export default function Camera({ onCode, onError }) {
  const video = useRef(null),
    callback = useRef(onCode),
    error = useRef(onError);
  callback.current = onCode;
  error.current = onError;
  useEffect(() => {
    let active = true,
      stream,
      timer,
      last = "",
      lastAt = 0;
    const canvas = document.createElement("canvas"),
      ctx = canvas.getContext("2d", { willReadFrequently: true });
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia)
        throw Error(
          "Camera access needs HTTPS and a supported camera. You can enter the ticket code below.",
        );
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      if (!active) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      video.current.srcObject = stream;
      await video.current.play();
      async function frame() {
        if (!active) return;
        const v = video.current;
        if (v?.videoWidth) {
          canvas.width = Math.min(720, v.videoWidth);
          canvas.height = Math.round(
            (v.videoHeight * canvas.width) / v.videoWidth,
          );
          ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
          const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const value = jsQR(pixels.data, pixels.width, pixels.height, {
            inversionAttempts: "dontInvert",
          })?.data;
          if (value && (value !== last || Date.now() - lastAt > 4000)) {
            last = value;
            lastAt = Date.now();
            await callback.current(value);
          }
        }
        if (active)
          timer = setTimeout(
            () => frame().catch((e) => error.current(e.message)),
            200,
          );
      }
      await frame();
    })().catch((e) => {
      if (active) error.current(e.message);
    });
    return () => {
      active = false;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);
  return (
    <video
      aria-label="Ticket scanner camera"
      ref={video}
      autoPlay
      muted
      playsInline
    />
  );
}
