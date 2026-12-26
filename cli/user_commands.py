"""User account commands."""

import sys
from contextlib import contextmanager

import click

import auth
from cli.utils import get_db_service, load_app_config
from models import Passkey, User


@contextmanager
def _database(ctx):
    """Open the database, and show account problems as a message."""
    config, _, _, _ = load_app_config(ctx.obj['config_path'])
    session = get_db_service(config).db_manager.get_session()
    try:
        yield session
    except auth.AuthError as e:
        click.echo(f"✗ {e}")
        sys.exit(1)
    finally:
        session.close()


def _get_user(session, username):
    """Find a user by name, or the only user if no name is given."""
    users = session.query(User).all()
    if not users:
        raise auth.AuthError("There are no users yet")
    if username is None:
        username = users[0].username if len(users) == 1 else click.prompt('Username')
    user = auth.find_user(session, username)
    if not user:
        raise auth.AuthError(f"There is no user called {username}")
    return user


def _get_passkeys(session, user):
    return session.query(Passkey).filter(Passkey.user_id == user.id).order_by(Passkey.created_at).all()


def _describe(passkey):
    used = f"last used {passkey.last_used_at:%Y-%m-%d %H:%M} UTC" if passkey.last_used_at else "not used yet"
    return f"{passkey.name} ({passkey.hostname}, added {passkey.created_at:%Y-%m-%d %H:%M} UTC, {used})"


def register_commands(cli):
    """Register user commands with main CLI."""

    @cli.group('user')
    def user_group():
        """Manage the login for the web interface."""

    @user_group.command('reset-password')
    @click.argument('username', required=False)
    @click.pass_context
    def reset_password(ctx, username):
        """Set a new password, for example if you forgot it.

        Asks whether to remove the user's passkeys too. Logs the user out
        everywhere. Creates the user if there isn't one yet.

        Examples:
            python -m main user reset-password
        """
        with _database(ctx) as session:
            user = None
            if session.query(User.id).first():
                user = _get_user(session, username)
            elif username is None:
                username = click.prompt('Username')

            password = click.prompt(f"New password for {user.username if user else username}",
                                    hide_input=True, confirmation_prompt=True)
            auth.check_password_rules(password, user.username if user else username)
            if user:
                passkeys = _get_passkeys(session, user)
                remove = False
                if passkeys:
                    click.echo("These passkeys can still log in:")
                    for passkey in passkeys:
                        click.echo(f"  {_describe(passkey)}")
                    remove = click.confirm("Remove them too?")
                auth.set_password(session, user, password)
                click.echo(f"✓ Password changed for {user.username}")
                if remove:
                    auth.remove_passkeys(session, user, passkeys)
                    click.echo(f"✓ Removed {len(passkeys)} passkey{'' if len(passkeys) == 1 else 's'}")
            else:
                user = auth.create_user(session, username, password)
                click.echo(f"✓ Created user {user.username}")

    @user_group.command('list-passkeys')
    @click.argument('username', required=False)
    @click.pass_context
    def list_passkeys(ctx, username):
        """List a user's passkeys.

        Examples:
            python -m main user list-passkeys
        """
        with _database(ctx) as session:
            user = _get_user(session, username)
            passkeys = _get_passkeys(session, user)
            click.echo(f"Passkeys for {user.username}: {len(passkeys)}")
            for passkey in passkeys:
                click.echo(f"  {_describe(passkey)}")

    @user_group.command('remove-passkeys')
    @click.argument('username', required=False)
    @click.option('--name', help='Remove only the passkey with this name')
    @click.option('--yes', is_flag=True, help='Do not ask for confirmation')
    @click.pass_context
    def remove_passkeys(ctx, username, name, yes):
        """Remove a user's passkeys, for example if a device was lost.

        Removes all of them, or one with --name. Logs the user out everywhere.
        The password keeps working.

        Examples:
            python -m main user remove-passkeys
            python -m main user remove-passkeys --name "My phone"
        """
        with _database(ctx) as session:
            user = _get_user(session, username)
            passkeys = _get_passkeys(session, user)
            if name is not None:
                passkeys = [p for p in passkeys if p.name.lower() == name.strip().lower()]
                if not passkeys:
                    raise auth.AuthError(f"{user.username} has no passkey called {name}. See: user list-passkeys")
                if len(passkeys) > 1:
                    # Always ask, even with --yes, rather than guess
                    click.echo(f"There are {len(passkeys)} passkeys with that name:")
                    for number, passkey in enumerate(passkeys, 1):
                        click.echo(f"  {number}. {_describe(passkey)}")
                    number = click.prompt('Which one', type=click.IntRange(1, len(passkeys)))
                    passkeys = [passkeys[number - 1]]
            elif not passkeys:
                click.echo(f"{user.username} has no passkeys")
                return

            click.echo("To remove:")
            for passkey in passkeys:
                click.echo(f"  {_describe(passkey)}")
            if not yes:
                click.confirm(f"Remove {'this passkey' if len(passkeys) == 1 else 'these passkeys'} "
                              f"and log {user.username} out everywhere?", abort=True)
            auth.remove_passkeys(session, user, passkeys)
            click.echo(f"✓ Removed {len(passkeys)} passkey{'' if len(passkeys) == 1 else 's'} "
                       f"and logged {user.username} out everywhere")
