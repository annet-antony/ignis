// Line icons for the role buttons; they inherit color from the button.
const PATHS = {
  scientist: (
    <>
      <path d="M9 3h6M10 3v6L4.5 18.5A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.5-2.5L14 9V3" />
      <path d="M7 15h10" />
    </>
  ),
  farmer: (
    <>
      <path d="M12 21V8" />
      <path d="M12 8c0-2.5 1.5-4 4-5 0 2.5-1.5 4.5-4 5ZM12 8c0-2.5-1.5-4-4-5 0 2.5 1.5 4.5 4 5Z" />
      <path d="M12 13c0-2.5 1.5-4 4-5 0 2.5-1.5 4.5-4 5ZM12 13c0-2.5-1.5-4-4-5 0 2.5 1.5 4.5 4 5Z" />
      <path d="M12 18c0-2.5 1.5-4 4-5 0 2.5-1.5 4.5-4 5ZM12 18c0-2.5-1.5-4-4-5 0 2.5 1.5 4.5 4 5Z" />
    </>
  ),
  land_manager: (
    <>
      <path d="M2 20h20" />
      <path d="m3 20 6-10 4 6 3-4 5 8" />
      <path d="M16 7a2 2 0 1 0 0-.01" />
    </>
  ),
  fire_responder: (
    <>
      <path d="M12 21c-4 0-7-2.7-7-6.5 0-3.3 2.5-5.5 4-8 .6 2 1.8 3 3 3.5C12 7 13 4.5 15 3c0 3.5 4 6 4 11.5 0 3.8-3 6.5-7 6.5Z" />
      <path d="M12 21c-1.7 0-3-1.2-3-3 0-1.7 1.5-2.7 2.2-4 .8 1 1.6 1.5 2.3 1.6.6-.7 1-1.2 1.3-1.8.8 1.3 1.2 2.4 1.2 3.7 0 2-1.4 3.5-4 3.5Z" />
    </>
  ),
}

export default function RoleIcon({ role }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="40"
      height="40"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[role]}
    </svg>
  )
}
