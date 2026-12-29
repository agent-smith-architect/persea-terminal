"use strict";

// A losing timeout would otherwise keep Node alive after successful teardown.
module.exports = async function boundedCleanup(cleanup, ms) {
  let timer;
  try {
    const deadline = new Promise((resolve) => { timer = setTimeout(resolve, ms); });
    await Promise.race([cleanup, deadline]);
  } finally {
    clearTimeout(timer);
  }
};
