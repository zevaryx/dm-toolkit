/** What messages tell people to type. The launchers and the Docker image set their own. */
const SOURCE = 'npm start --';

/** For a command with options after it. An empty variable counts as not set. */
export const COMMAND = process.env.DMTK_COMMAND || SOURCE;

/** To start the app without options. npm needs its `--` only before those, and a container stays in the background. */
export const PLAIN_COMMAND = process.env.DMTK_DOCKER === '1' ? 'docker compose up -d' : COMMAND.replace(/ --$/, '');
