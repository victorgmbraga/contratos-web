import InlineWorker from './worker.js?worker&inline';

export const createWorker = () => new InlineWorker();
