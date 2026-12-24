//! Runs random entries on two children's points, with repeated IDs, and adds them up another way.

use proptest::prelude::*;
use rules::points::{Entry, Kind, Points};
use uuid::Uuid;

proptest! {
    #[test]
    fn a_source_is_paid_once_and_nothing_goes_below_zero(
        changes in proptest::collection::vec(
            (0..5_usize, 0..30_u128, 0..2_u128, 100..103_u128, -2..9_i64),
            1..100,
        ),
    ) {
        let mut ledger: Vec<Entry> = Vec::new();
        for (kind, id, child, source, points) in changes {
            let (id, child) = (Uuid::from_u128(id), Uuid::from_u128(child));
            let source = Uuid::from_u128(source);
            let sum = |entries: &mut dyn Iterator<Item = &Entry>| -> i64 {
                entries.map(|e| e.points).sum()
            };
            let mut book = Points {
                child,
                balance: sum(&mut ledger.iter().filter(|e| e.child == child)),
                // Everything, so that a repeated ID is always seen.
                entries: ledger.clone(),
            };
            let changed = match kind {
                0 => book.award(id, source, points),
                1 => book.reverse(id, source),
                2 => book.spend(id, source, points),
                3 => book.refund(id, source, points),
                _ => book.correct(id, points),
            };
            if changed.is_err() {
                continue;
            }
            prop_assert!(!ledger.iter().any(|e| e.id == id));
            ledger = book.entries;

            let of_child = sum(&mut ledger.iter().filter(|e| e.child == child));
            prop_assert_eq!(of_child, book.balance);
            prop_assert!(of_child >= 0);
            let awarded = |e: &&Entry| {
                e.source == source && matches!(e.kind, Kind::Award | Kind::Reversal)
            };
            let largest = ledger.iter().filter(awarded).map(|e| e.points).max();
            prop_assert!((0..=largest.unwrap_or(0)).contains(&sum(&mut ledger.iter().filter(awarded))));
            let awards = ledger.iter().filter(|e| e.source == source && e.kind == Kind::Award);
            let reversals = ledger.iter().filter(|e| e.source == source && e.kind == Kind::Reversal);
            prop_assert!(awards.count() <= reversals.count() + 1);
            for spend in ledger.iter().filter(|e| e.kind == Kind::Spend) {
                let refunded = sum(&mut ledger.iter().filter(|e| e.undoes == Some(spend.id)));
                prop_assert!(refunded <= -spend.points);
            }
        }
    }
}
