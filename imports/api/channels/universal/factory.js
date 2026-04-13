import {
  createUniversalChannelAdapter,
  createUniversalChannelFromRecord,
  listUniversalChannelDefinitions,
} from './adapters.js';

export class ChannelFactory {
  createChannel(type, config = {}) {
    return createUniversalChannelAdapter(type, config);
  }

  createFromConnectionRecord(record = {}) {
    return createUniversalChannelFromRecord(record);
  }

  async validateBeforeActivation(type, connectionInput = {}) {
    const channel = this.createChannel(type, { connectionInput });
    const status = await channel.connect(connectionInput);
    return {
      channel,
      status,
      ready: !!(status && status.valid),
    };
  }

  listSupportedChannels() {
    return listUniversalChannelDefinitions();
  }
}

export function createChannel(type, config = {}) {
  return new ChannelFactory().createChannel(type, config);
}
