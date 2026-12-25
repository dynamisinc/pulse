/**
 * features/portal/modules/index.ts
 * ---------------------------------------------------------------------------
 * The portal's module registrations (orchestrator-owned; PC-5). Each line imports
 * one module story's `register.ts` for its side effect, so `PortalLayout` finds
 * the module in the app registry. Importing this file is what puts a module on
 * the participant portal; `features/portal/index.ts` imports it once.
 *
 * Add a line when a module story merges; never import a module's barrel here
 * (barrels do not register). Order of the lines does not matter: each
 * registration carries its own region and order.
 *
 * World: participant.
 */

import './topStories/register' // story 09 (#773)
import './socialStream/register' // story 10 (#774): Social Stream + Trending
import './pressLatest/register' // story 11 (#775)
import './weather/register' // story 12 (#776)
