import { ButtonLink, type ButtonLinkProps } from "@notlost/design-system";
import { useHref, useLinkClickHandler, type To } from "react-router";

export interface RouterButtonLinkProps extends Omit<ButtonLinkProps, "href" | "onClick"> {
  /** The screen it opens, inside the app. */
  to: To;
}

/** A ButtonLink to another screen of the app: the router navigates, so the page doesn't load again. */
export function RouterButtonLink({ to, ...rest }: RouterButtonLinkProps) {
  const href = useHref(to);
  const onClick = useLinkClickHandler(to);
  return <ButtonLink href={href} onClick={onClick} {...rest} />;
}
