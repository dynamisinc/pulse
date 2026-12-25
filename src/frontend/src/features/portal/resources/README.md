# Resources shelf (`features/portal/resources/`)

Exercise-portal story 15 (#779): the one out-of-fiction surface (PRT-022, D2-007). system-ui,
exercise green, an "EXERCISE MATERIALS" badge; not the portal skin, not COBRA, not MUI.

## Mounting (story 17)

Done in `../PortalChannel.tsx`. The contract it follows:

1. In the portal channel's element, route the shelf **before** the portal skin / world-state /
   masthead / layout wrapping, and register nothing extra (it is not a channel):

   ```tsx
   <Routes>
     <Route path="/portal" element={<PortalHome />} />      {/* skin > masthead > layout */}
     <Route path="/portal/resources/*" element={<ResourcesPage />} />  {/* no skin */}
     <Route path="*" element={<ChannelNotFound />} />
   </Routes>
   ```

   The channel registration's `themeScope` must not be `PortalSkinScope`, or the shelf ends up
   inside it. `ResourcesPage` renders its own `main`, focuses its `h1` and sets `document.title`.

2. On the portal page, pass `PortalDto.hasResources` to both entry points:

   ```tsx
   <PortalLayout ... after={<ResourcesLink hasResources={portal.hasResources} />} />
   <footer><ResourcesLink hasResources={portal.hasResources} placement="footer" /></footer>
   ```

## Freshness

Nothing pushes a hide to the shelf. It re-reads on every mount, when the tab becomes visible again
(`visibilitychange`, not every window focus) and when the connection returns. A resource hidden
while the tab stays visible remains on screen until one of those. Opening the shelf offline shows
the error state with "Try again" and "You appear to be offline", never a cached copy. When the
tab becomes visible again, the last read stays up for up to one round trip while the re-read runs.

A disabled `portal` channel is `ChannelNotFound` from the channel route guard; an empty shelf is
`ChannelNotFound` from this page.
