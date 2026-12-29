// Positions are evenly spaced. Only the corresponding milliseconds are stored.
const waitScale = (() => {
  const stops = [0];
  for (const [end, step] of [
    [250, 10],
    [1000, 25],
    [2000, 50],
    [3000, 100],
    [5000, 250],
  ]) {
    for (let ms = stops.at(-1) + step; ms <= end; ms += step) stops.push(ms);
  }
  function position(ms) {
    const upper = stops.findIndex((value) => value >= ms);
    if (upper < 0) return stops.length - 1;
    if (upper === 0) return 0;
    return stops[upper] - ms < ms - stops[upper - 1] ? upper : upper - 1;
  }
  return {
    max: stops.length - 1,
    position,
    milliseconds: (index) => stops[index],
    label: (ms) => ms / 1000 + "초",
  };
})();
