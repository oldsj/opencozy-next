package org.opencozy.display;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public final class CornerHoldTest {
    private static final long START = 1_000;
    private static final long LONG_ENOUGH = START + CornerHold.HOLD_MS;

    private final CornerHold hold = new CornerHold(100);

    @Test
    public void needsTheWholeTimeAndAnswersOnce() {
        assertTrue(hold.down(20, 20, START));
        hold.move(30, 25);
        assertFalse(hold.complete(LONG_ENOUGH - 1));
        assertTrue(hold.complete(LONG_ENOUGH));
        assertFalse(hold.complete(LONG_ENOUGH + 1));
    }

    @Test
    public void startsOnlyInTheCorner() {
        assertFalse(hold.down(101, 20, START));
        hold.move(20, 20);
        assertFalse(hold.complete(LONG_ENOUGH));
    }

    @Test
    public void leavingTheCornerEndsItEvenAfterComingBack() {
        hold.down(20, 20, START);
        hold.move(20, 101);
        hold.move(20, 20);
        assertFalse(hold.complete(LONG_ENOUGH));
    }

    @Test
    public void aSecondFingerOrLiftingEndsIt() {
        hold.down(20, 20, START);
        hold.cancel();
        hold.move(20, 20);
        assertFalse(hold.complete(LONG_ENOUGH));
    }
}
