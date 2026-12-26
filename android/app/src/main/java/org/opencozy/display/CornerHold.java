package org.opencozy.display;

/**
 * One finger resting in the screen's top-left corner for a while: an adult's way to the app's own
 * question. A second finger, leaving the corner or lifting ends it. It only watches; the page still
 * gets every touch. Times are in milliseconds, on one clock.
 */
final class CornerHold {
    static final long HOLD_MS = 5_000;

    private final float size;
    private boolean held;
    private long since;

    /** The corner is a square with this side, in the same unit as the touches. */
    CornerHold(float size) {
        this.size = size;
    }

    /** The first finger touches the screen. Returns whether a hold begins. */
    boolean down(float x, float y, long now) {
        held = inCorner(x, y);
        since = now;
        return held;
    }

    void move(float x, float y) {
        held = held && inCorner(x, y);
    }

    /** Lifted, a second finger, a turned screen: this touch no longer counts. */
    void cancel() {
        held = false;
    }

    /** Whether the finger has rested there long enough. True once per hold. */
    boolean complete(long now) {
        if (!held || now - since < HOLD_MS) {
            return false;
        }
        held = false;
        return true;
    }

    private boolean inCorner(float x, float y) {
        return x >= 0 && y >= 0 && x <= size && y <= size;
    }
}
