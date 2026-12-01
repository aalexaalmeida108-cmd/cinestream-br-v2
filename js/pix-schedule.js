// PIX reminder schedule.
//
// Donation strip windows:
//   - 01/12/2026 to 07/12/2026   (one week, active now)
//   - 28/12/2026 to 03/01/2027   (one week)
//   - From February 2027 onward: recurring monthly pattern
//        * first week of the month (days 1-7)
//        * week starting on day 28 (up to 7 days, may cross into next month)
//
// This file is loaded synchronously in <head> on purpose: it runs before the
// first paint, so a hidden window never flashes the strip for a frame.
//
// Override for testing or a manual campaign:
//   ?pix=on    force the strip on
//   ?pix=off   force the strip off

(function () {
  'use strict';

  function isVisible(now) {
    var d = new Date(now || new Date());
    var y = d.getFullYear();
    var m = d.getMonth();   // 0 = January
    var day = d.getDate();
    var nowMs = d.getTime();

    // Fixed campaign windows for December 2026 / January 2027.
    if (y === 2026 && m === 11) { // December
      return day <= 7 || day >= 28;
    }
    if (y === 2027 && m === 0) {  // January
      return day <= 3;
    }

    // From February 2027 onward: recurring monthly pattern.
    // First week: days 1-7.
    if (day >= 1 && day <= 7) return true;

    // Week starting on day 28: up to 7 days, may cross into next month.
    var start28 = new Date(y, m, 28).getTime();
    var diff28 = Math.round((nowMs - start28) / 86400000);
    if (diff28 >= 0 && diff28 < 7) return true;

    return false;
  }

  function daysUntilVisible(now) {
    var d = new Date(now || new Date());
    var y = d.getFullYear();
    var m = d.getMonth();
    var day = d.getDate();
    var nowMs = d.getTime();

    // December 2026
    if (y === 2026 && m === 11) {
      if (day <= 7) return 0;
      if (day >= 28) return 0;
      return 28 - day; // days until day 28
    }
    // January 2027
    if (y === 2027 && m === 0) {
      if (day <= 3) return 0;
      // Next visible window: 1st of February
      var next = new Date(y, 1, 1).getTime();
      return Math.round((next - nowMs) / 86400000);
    }

    // From February onward: check next day 1 or day 28.
    var start1 = new Date(y, m, 1).getTime();
    var start28 = new Date(y, m, 28).getTime();
    var diff1 = Math.round((start1 - nowMs) / 86400000);
    var diff28 = Math.round((start28 - nowMs) / 86400000);

    if (diff1 >= 0) return diff1;          // upcoming 1st of this month
    if (diff28 >= 0) return diff28;        // upcoming 28th of this month

    // Neither passed yet this month: next month's 1st.
    var nextMonth1 = new Date(y, m + 1, 1).getTime();
    return Math.round((nextMonth1 - nowMs) / 86400000);
  }

  function forcedState() {
    try {
      var value = new URLSearchParams(window.location.search).get('pix');
      if (value === 'on' || value === '1') return true;
      if (value === 'off' || value === '0') return false;
    } catch (error) {
      // Older browsers without URLSearchParams: fall through to the schedule.
    }
    return null;
  }

  var forced = forcedState();
  var visible = forced === null ? isVisible() : forced;

  if (!visible) {
    document.documentElement.className += ' pix-off';
  }

  window.CinePix = {
    isVisible: isVisible,
    daysUntilVisible: daysUntilVisible,
    forced: forced
  };
})();
