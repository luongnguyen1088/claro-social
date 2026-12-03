import { TypedSearchAttributes } from '@temporalio/common';
import {
  organizationId,
  postId as postIdSearchParam,
} from './temporal.search.attribute';

// Scheduling waits inside postWorkflowV112 using the current database publishDate.
// Keep postNow unset so recovery also retains the workflow's QUEUE-state guard.
export function postWorkflowOptions(
  taskQueue: string,
  postId: string,
  orgId: string
) {
  return {
    workflowId: `post_${postId}`,
    taskQueue: 'main',
    args: [{ taskQueue, postId, organizationId: orgId }],
    typedSearchAttributes: new TypedSearchAttributes([
      { key: postIdSearchParam, value: postId },
      { key: organizationId, value: orgId },
    ]),
  };
}
