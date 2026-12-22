'use strict';

const { EventEmitter } = require('events');

/**
 * Modular Pub/Sub Event Bus for real-time fanout.
 *
 * Current implementation: in-process EventEmitter (single backend instance).
 * Horizontal scaling path: swap publish/subscribe internals with Redis Pub/Sub
 * (e.g., ioredis publisher + subscriber clients) without changing wsServer or simulator.
 */
class EventBus {
  constructor() {
    this.emitter = new EventEmitter();
    this.emitter.setMaxListeners(500);
  }

  publish(channel, payload) {
    this.emitter.emit(channel, payload);
  }

  subscribe(channel, handler) {
    this.emitter.on(channel, handler);
    return () => {
      this.emitter.off(channel, handler);
    };
  }
}

module.exports = new EventBus();
