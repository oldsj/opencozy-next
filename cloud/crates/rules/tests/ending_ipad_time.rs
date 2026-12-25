//! A parent ends iPad time in two goes, and the iPad's answer to the first comes after the second.

#![allow(clippy::unwrap_used)]

use jiff::civil::Date;
use rules::ipad::{End, Ended, Ipad};
use rules::{By, Moment, Now, Refusal};
use uuid::Uuid;

#[test]
fn a_late_answer_banks_only_what_it_names() {
    let at = |seconds: i64| Now {
        at: Moment(1_790_000_000 + seconds),
        zone: rules::day::zone("UTC").unwrap(),
        first_day: Date::MIN,
    };
    let mut ids = (1..).map(Uuid::from_u128);
    let mut new_id = || ids.next().unwrap();
    let mut ipad = Ipad {
        hours: None,
        bank: Default::default(),
        windows: Vec::new(),
    };
    // One window for each gift, so starting it all at once makes three.
    let gifts = [new_id(), new_id(), new_id()];
    for gift in gifts {
        ipad.bank.add(gift, None, 600).unwrap();
    }
    ipad.start(1800, By::Child, &at(0), &mut new_id).unwrap();

    let queued = ipad.end_early(End::Queued, true, &at(100)).unwrap();
    assert_eq!(queued.put_back, 1200);
    assert_eq!(ipad.unlocked_until(&at(100)), Some(at(600).at));
    let all = ipad.end_early(End::Now, true, &at(110)).unwrap();
    assert_ne!(all.window, queued.window);
    assert_eq!((all.put_back, all.until), (1690, at(1800).at));
    // Whoever ends it again doesn't change what the first one wanted.
    assert_eq!(ipad.end_early(End::Now, false, &at(110)), Ok(all));
    assert_eq!(ipad.unlocked_until(&at(110)), None);
    assert_eq!(ipad.games_seconds(&at(110)), 0);

    // The iPad is still open for the first window, and may not have heard that it ended too.
    let ended = |seconds| Ended {
        cut: seconds,
        put_back: seconds,
    };
    assert_eq!(ipad.locked(queued.window, &at(200)), Ok(ended(1200)));
    assert_eq!(ipad.waiting(&at(200)).unwrap().window, all.window);
    let refused = ipad.start(60, By::Parent, &at(200), &mut new_id);
    assert!(matches!(refused, Err(Refusal::WaitingForIpad { .. })));
    // How much of the first gift was used isn't known yet. The others are back.
    assert!(ipad.bank_to_close(gifts[0], &at(200)).is_err());
    assert!(ipad.bank_to_close(gifts[1], &at(200)).is_ok());

    assert_eq!(ipad.locked(all.window, &at(250)), Ok(ended(350)));
    assert_eq!(ipad.locked(all.window, &at(260)), Ok(ended(0)));
    assert_eq!(ipad.bank.left(), 1550);
    assert!(ipad.bank_to_close(gifts[0], &at(260)).is_ok());
    assert!(ipad.start(60, By::Parent, &at(260), &mut new_id).is_ok());
}
