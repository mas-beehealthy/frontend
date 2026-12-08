import type { PropsWithChildren } from "react";
import { ScrollViewStyleReset, useServerDocumentContext } from "expo-router/html";

import { colors } from "../constants/app-theme";
import { appDescription, appName, getPageTitle } from "../lib/web-metadata";

export default function RootHtml({ children, pathname }: PropsWithChildren<{ pathname?: string }>) {
  const { htmlAttributes, bodyAttributes, headNodes, bodyNodes } = useServerDocumentContext();
  const title = getPageTitle(pathname);

  return (
    <html lang="en" {...htmlAttributes}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title}</title>
        <meta name="description" content={appDescription} />
        <meta name="application-name" content={appName} />
        <meta name="theme-color" content={colors.background} />
        <meta name="apple-mobile-web-app-title" content={appName} />
        <link rel="manifest" href="/manifest.json" />
        <link rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon.png" />
        <meta property="og:type" content="website" />
        <meta property="og:site_name" content={appName} />
        <meta property="og:title" content={title} />
        <meta property="og:description" content={appDescription} />
        <ScrollViewStyleReset />
        {headNodes}
      </head>
      <body {...bodyAttributes}>
        {children}
        {bodyNodes}
      </body>
    </html>
  );
}
