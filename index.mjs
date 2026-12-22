import { createService } from './backend/service.mjs';

let service;

export const MagpieLiveSubPlugin = {
  id: 'magpie-livesub',
  async server(_input, options) {
    if (!service) service = createService(options || {});
    await service.start();
    return {};
  }
};

export default MagpieLiveSubPlugin;
