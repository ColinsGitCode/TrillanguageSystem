'use strict';

// The one spelling for on/off switches read from the environment.
// 1/true/yes/on turn a switch on and 0/false/no/off turn it off, in any case
// and with surrounding spaces ignored. An unset, empty or unrecognised value
// keeps the switch's documented default. Dependency-free so the logger and
// every entrypoint can use it.

const ON = /^(1|true|yes|on)$/iu;
const OFF = /^(0|false|no|off)$/iu;

function parseFlag(value, defaultValue = false) {
  const text = String(value ?? '').trim();
  if (ON.test(text)) return true;
  if (OFF.test(text)) return false;
  return defaultValue;
}

function envFlag(name, defaultValue = false, env = process.env) {
  return parseFlag(env[name], defaultValue);
}

module.exports = { envFlag, parseFlag };
