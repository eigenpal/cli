/** Lane D: datasets add, datasets reviews, and the dataset parts of `check` and `eval`. */
import { registerDatasetCheck } from '../project/lib/local';
import { evalHooks } from '../runs/lib/eval';
import { datasetsAdd } from './add';
import { datasetFolderCheck } from './check-dataset';
import { localDatasetForEval } from './lib/eval-dataset';
import { datasetsReviewsCommands } from './reviews';

registerDatasetCheck(datasetFolderCheck);
evalHooks.localDataset = (args) => localDatasetForEval(args);

export const datasetCommands = [datasetsAdd, ...datasetsReviewsCommands];
