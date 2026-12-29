"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Zap } from "lucide-react";
import { Button } from "@/components/ui/button";

/** How long the strobe holds the screen before the page comes back. */
export const LASER_STROBE_MS = 1800;
const ZAP_INTERVAL_S = 0.09;
const ZAP_TOP_HZ = 2100;
const ZAP_LOW_HZ = 1470;
const ZAP_END_HZ = 220;
const ZAP_LENGTH_S = 0.08;
const ZAP_GAIN = 0.25;
const MASTER_GAIN = 0.5;
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/** The beams fan out from the middle of the screen, one colour each. */
const LASER_BEAMS: readonly { angle: number; color: string }[] = [
  { angle: -72, color: "#ff2d2d" },
  { angle: -45, color: "#3dff4c" },
  { angle: -18, color: "#35c8ff" },
  { angle: 10, color: "#ff2d2d" },
  { angle: 38, color: "#c04cff" },
  { angle: 64, color: "#3dff4c" },
  { angle: 92, color: "#ffb000" },
  { angle: -100, color: "#35c8ff" },
];

/** One zap per strobe beat: a sawtooth falling fast, ending in silence. */
function startLaserSound(): AudioContext | null {
  try {
    const context = new AudioContext();
    const master = context.createGain();
    master.gain.value = MASTER_GAIN;
    master.connect(context.destination);

    const zaps = Math.round(LASER_STROBE_MS / 1000 / ZAP_INTERVAL_S);
    for (let index = 0; index < zaps; index++) {
      const at = context.currentTime + index * ZAP_INTERVAL_S;
      const oscillator = context.createOscillator();
      const envelope = context.createGain();
      oscillator.type = "sawtooth";
      // alternate the pitch so a run of zaps reads as separate shots
      oscillator.frequency.setValueAtTime(index % 2 === 0 ? ZAP_TOP_HZ : ZAP_LOW_HZ, at);
      oscillator.frequency.exponentialRampToValueAtTime(ZAP_END_HZ, at + ZAP_LENGTH_S);
      envelope.gain.setValueAtTime(ZAP_GAIN, at);
      envelope.gain.exponentialRampToValueAtTime(0.0001, at + ZAP_LENGTH_S);
      oscillator.connect(envelope).connect(master);
      oscillator.start(at);
      oscillator.stop(at + ZAP_LENGTH_S);
    }

    if (context.state === "suspended") {
      void context.resume().catch((err) => console.error("Failed to resume the laser audio:", err));
    }
    return context;
  } catch (err) {
    console.error("Failed to start the laser sound:", err);
    return null;
  }
}

/** The top bar's easter egg: a laser strobe that shouts and stops on its own. */
export function LaserStrobeButton() {
  const [active, setActive] = useState(false);
  const [still, setStill] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audio = useRef<AudioContext | null>(null);

  const shutdown = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const context = audio.current;
    audio.current = null;
    if (context) {
      void context.close().catch((err) => console.error("Failed to close the laser audio:", err));
    }
  }, []);

  useEffect(() => shutdown, [shutdown]);

  const fire = useCallback(() => {
    shutdown();
    setStill(window.matchMedia(REDUCED_MOTION_QUERY).matches);
    audio.current = startLaserSound();
    setActive(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      setActive(false);
      shutdown();
    }, LASER_STROBE_MS);
  }, [shutdown]);

  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={fire}
        aria-label="Laser strobe"
        title="Laser strobe"
        className="hidden md:inline-flex"
      >
        <Zap className="h-3.5 w-3.5" />
      </Button>
      {active
        ? createPortal(
            <div
              data-slot="laser-strobe"
              role="status"
              className="fixed inset-0 z-[100] flex items-center justify-center overflow-hidden"
            >
              <div
                aria-hidden
                className={
                  still
                    ? "laser-still-backdrop absolute inset-0"
                    : "laser-backdrop absolute inset-0"
                }
              />
              {still ? null : (
                <div aria-hidden className="absolute inset-0">
                  {LASER_BEAMS.map((beam, index) => (
                    <span
                      key={beam.angle}
                      className="laser-beam"
                      style={
                        {
                          "--laser-color": beam.color,
                          "--laser-angle": `${beam.angle}deg`,
                          "--laser-delay": `${(index * 41) % 320}ms`,
                        } as CSSProperties
                      }
                    />
                  ))}
                </div>
              )}
              <span className={still ? "laser-text laser-still relative" : "laser-text relative"}>
                AWAWA
              </span>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
