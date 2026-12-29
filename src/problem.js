// An error whose message is meant for the person using the app.
export class Problem extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}
