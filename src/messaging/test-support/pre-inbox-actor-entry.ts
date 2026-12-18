/** Isolated v15 actor for populated upgrade tests. */
import { runDatabaseActorIfRequested } from '../../databases/database-actor-bootstrap';
import { preInboxMessagingRealm } from './pre-inbox-realm';
import { MESSAGING_ACTOR_FLAG } from '../actor-bootstrap';
if (!await runDatabaseActorIfRequested({ realm: preInboxMessagingRealm, actorFlag: MESSAGING_ACTOR_FLAG })) process.exit(64);
