import { Link } from "react-router";

/** "Ver planes" link next to a plan-limit message. */
export function PlansLink() {
  return (
    <>
      {" "}
      <Link to="/plan" className="font-bold text-link underline underline-offset-2">
        Ver planes
      </Link>
    </>
  );
}
