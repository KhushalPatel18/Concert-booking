const USERS = ['user1', 'user2', 'user3', 'user4', 'user5'];

export default function UserPicker({ activeUser, onSelectUser, disabled }) {
  return (
    <div className="user-picker" role="group" aria-label="Select user">
      {USERS.map((user) => {
        const isActive = user === activeUser;
        return (
          <button
            key={user}
            type="button"
            className={`user-picker__btn ${isActive ? 'user-picker__btn--active' : ''}`}
            aria-pressed={isActive}
            disabled={disabled}
            onClick={() => {
              if (!isActive) {
                onSelectUser(user);
              }
            }}
          >
            {user}
          </button>
        );
      })}
    </div>
  );
}
